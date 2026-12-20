function reply(res, code, body) {
  res.status(code).setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(body));
}

function normalizePhone(v) {
  let p = String(v || "").replace(/[^\d+]/g, "");
  if (p.startsWith("+")) p = p.slice(1);
  if (p.startsWith("0")) p = "254" + p.slice(1);
  if (p.startsWith("7") || p.startsWith("1")) p = "254" + p;
  if (!/^254[17]\d{8}$/.test(p)) {
    throw new Error("Enter a valid Kenyan M-Pesa number, e.g. 07XXXXXXXX.");
  }
  return p;
}

function timestamp() {
  const o = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Nairobi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  })
    .formatToParts(new Date())
    .reduce((a, x) => ((a[x.type] = x.value), a), {});
  return `${o.year}${o.month}${o.day}${o.hour}${o.minute}${o.second}`;
}

async function safeJson(response) {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 300) };
  }
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return reply(res, 405, { error: "Method not allowed." });
  }

  const consumerKey = (process.env.MPESA_CONSUMER_KEY || "").trim();
  const consumerSecret = (process.env.MPESA_CONSUMER_SECRET || "").trim();
  const passkey = (process.env.MPESA_PASSKEY || "").trim();
  const shortcode = (process.env.MPESA_SHORTCODE || "").trim();
  const partyB = (process.env.MPESA_PARTY_B || shortcode).trim();
  const txType = (process.env.MPESA_TRANSACTION_TYPE || "CustomerPayBillOnline").trim();
  const env = (process.env.MPESA_ENV || "sandbox").trim().toLowerCase();
  const rawBaseUrl = (process.env.APP_BASE_URL || "").trim();

  if (![consumerKey, consumerSecret, passkey, shortcode, rawBaseUrl].every(Boolean)) {
    return reply(res, 500, { error: "Vercel environment variables are incomplete." });
  }

  const baseUrl = (/^https?:\/\//i.test(rawBaseUrl) ? rawBaseUrl : `https://${rawBaseUrl}`).replace(/\/+$/, "");
  const host = env === "live" ? "https://api.safaricom.co.ke" : "https://sandbox.safaricom.co.ke";

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    const phone = normalizePhone(body.phone);
    const amount = Math.round(Number(body.amount));

    if (!Number.isInteger(amount) || amount < 1) {
      return reply(res, 400, { error: "Amount must be a positive whole number in KES." });
    }

    const basic = Buffer.from(`${consumerKey}:${consumerSecret}`).toString("base64");
    const tr = await fetch(`${host}/oauth/v1/generate?grant_type=client_credentials`, {
      headers: { Authorization: `Basic ${basic}` }
    });
    const td = await safeJson(tr);

    if (!tr.ok || !td.access_token) {
      return reply(res, 502, {
        error: td.errorMessage || td.error_description || `Daraja auth failed (HTTP ${tr.status}). Check Key, Secret & MPESA_ENV.`
      });
    }

    const ts = timestamp();
    const password = Buffer.from(`${shortcode}${passkey}${ts}`).toString("base64");

    const payload = {
      BusinessShortCode: shortcode,
      Password: password,
      Timestamp: ts,
      TransactionType: txType,
      Amount: amount,
      PartyA: phone,
      PartyB: partyB,
      PhoneNumber: phone,
      CallBackURL: `${baseUrl}/api/mpesa-callback`,
      AccountReference: "TAGOPTION",
      TransactionDesc: "Tag Option Deposit"
    };

    const sr = await fetch(`${host}/mpesa/stkpush/v1/processrequest`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${td.access_token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    });

    const sd = await safeJson(sr);
    if (!sr.ok || sd.ResponseCode !== "0") {
      return reply(res, 502, {
        error: sd.errorMessage || sd.ResponseDescription || `Daraja STK failed (HTTP ${sr.status}).`,
        details: sd
      });
    }

    return reply(res, 200, {
      checkoutRequestId: sd.CheckoutRequestID,
      merchantRequestId: sd.MerchantRequestID,
      responseDescription: sd.ResponseDescription
    });
  } catch (e) {
    return reply(res, 400, { error: e.message || "Invalid request." });
  }
}