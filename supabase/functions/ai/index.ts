// Reads receipt photos and names typed items, for members of the owner's household only.
// The Anthropic key lives in the function's secrets and never reaches the browser.
import { createClient } from "npm:@supabase/supabase-js@2.119.0";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const CATS = ["dairy", "cheese", "meat", "fish", "veg", "fruit", "bread", "eggs", "ready", "sauce", "dry", "drink", "sweets", "other", "house"];
const LOCS = ["fridge", "freezer", "pantry", "house"];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

async function claude(model: string, content: unknown[], maxTokens: number) {
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) throw new Error("no_key");
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model, max_tokens: maxTokens, messages: [{ role: "user", content }] }),
  });
  if (!r.ok) throw new Error("anthropic_" + r.status + ": " + (await r.text()).slice(0, 300));
  const data = await r.json();
  const text = (data.content || []).map((c: { text?: string }) => c.text || "").join("");
  const start = text.indexOf("{"), end = text.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("no_json");
  return JSON.parse(text.slice(start, end + 1));
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method" }, 405);

  const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: u } = await admin.auth.getUser(jwt);
  if (!u?.user) return json({ error: "auth" }, 401);
  const { data: m } = await admin.from("members").select("household_id, households(ai)").eq("user_id", u.user.id).maybeSingle();
  // deno-lint-ignore no-explicit-any
  if (!m) return json({ error: "forbidden" }, 403);

  let body: { mode?: string; name?: string; image?: string; shop?: { id: string; name: string }[]; user_id?: string; password?: string };
  try { body = await req.json(); } catch { return json({ error: "body" }, 400); }

  // Household members: list each other and reset each other's password (no email needed).
  if (body.mode === "members") {
    const { data: rows } = await admin.from("members").select("user_id, created_at").eq("household_id", m.household_id).order("created_at");
    const out = [];
    for (const r of rows || []) {
      const { data: x } = await admin.auth.admin.getUserById(r.user_id);
      out.push({ id: r.user_id, email: x?.user?.email || "", me: r.user_id === u.user.id });
    }
    return json({ members: out });
  }
  if (body.mode === "reset") {
    const target = String(body.user_id || ""), password = String(body.password || "");
    if (password.length < 6 || password.length > 72) return json({ error: "short" }, 400);
    if (target === u.user.id) return json({ error: "self" }, 400);
    const { data: t } = await admin.from("members").select("household_id").eq("user_id", target).maybeSingle();
    if (!t || t.household_id !== m.household_id) return json({ error: "forbidden" }, 403);
    const { error } = await admin.auth.admin.updateUserById(target, { password });
    if (error) { console.error(error.message); return json({ error: "reset" }, 500); }
    return json({ ok: true });
  }

  // deno-lint-ignore no-explicit-any
  if (!(m as any).households?.ai) return json({ error: "forbidden" }, 403);

  try {
    if (body.mode === "guess") {
      const name = String(body.name || "").slice(0, 120);
      const out = await claude("claude-haiku-5-5", [{
        type: "text",
        text: `Kitchen inventory app in Spain. The user typed an item: "${name}". Return ONLY JSON {"ru":"short Russian name","es":"short Spanish name","cat":one of ${JSON.stringify(CATS)},"loc":one of ${JSON.stringify(LOCS)}}. "house" = cleaning, hygiene, household goods. Keep the user's meaning; just translate and categorise.`,
      }], 200);
      return json(out);
    }

    if (body.mode === "receipt") {
      const img = String(body.image || "");
      if (!img || img.length > 7_000_000) return json({ error: "image" }, 400);
      const list = (body.shop || []).slice(0, 100).map((s) => ({ id: String(s.id), name: String(s.name).slice(0, 80) }));
      const out = await claude("claude-sonnet-5-5", [
        { type: "image", source: { type: "base64", media_type: "image/jpeg", data: img } },
        {
          type: "text",
          text: `This is a photo of a Spanish supermarket receipt (Mercadona, Consum, or a small Slavic shop; text is in Spanish, product names are abbreviated, e.g. "LECHE SEMI HDO" or "PECHUGA POLLO").
Return ONLY JSON: {"date":"YYYY-MM-DD or null","items":[{"ru":"clear short Russian name","es":"clear short Spanish name (expand abbreviations)","cat":one of ${JSON.stringify(CATS)},"loc":one of ${JSON.stringify(LOCS)},"qty":integer,"food":true|false,"shop":"id or null"}]}
Rules: one entry per product (merge repeated lines into qty; a weighed product is qty 1). Skip totals, VAT, payment and discount lines. Skip carrier bags (BOLSA) entirely. food=false for cleaning, hygiene, paper, pet and other household goods, and give them loc "house". For food, loc = where a household in Spain normally keeps it (frozen goods: freezer; UHT milk, tins, pasta, oil: pantry; fresh meat, dairy, most produce: fridge; bananas, potatoes, onions, bread: pantry).
"shop": if the product clearly covers an entry of this shopping list, give that entry's id, else null. Shopping list: ${JSON.stringify(list)}`,
        },
      ], 4000);
      return json(out);
    }

    return json({ error: "mode" }, 400);
  } catch (e) {
    const msg = String((e as Error).message || e);
    console.error(msg);
    return json({ error: msg.startsWith("anthropic_429") ? "rate" : "ai" }, 502);
  }
});
