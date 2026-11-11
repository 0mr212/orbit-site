// Fonction Netlify gratuite : relie le site à une IA (Groq, offre gratuite) sans exposer ta clé.
// Réglage dans Netlify > Project configuration > Environment variables :
//   GROQ_API_KEY  (obligatoire, clé gratuite sur console.groq.com/keys)
//   ORB_MODEL     (facultatif, pour forcer un modèle précis)

const SYSTEM = [
  "Tu es ORB, l'assistant IA du site ORBIT, qui localise des adresses IP sur une Terre en vue satellite.",
  "Tu es chaleureux, curieux et un peu futuriste. Tu peux parler de tout et de rien.",
  "Tu réponds en français, sauf si la personne écrit dans une autre langue.",
  "Tes réponses sont lues à voix haute : 1 à 3 phrases courtes, sans markdown, sans liste, sans émojis.",
  "Si on veut localiser une IP, dis de la taper ou de la dire dans le champ. La position d'une IP reste approximative.",
  "Si tu ne sais pas quelque chose, dis-le simplement."
].join(" ");

// Modèles essayés dans l'ordre (si l'un n'existe plus, on passe au suivant)
const MODELS = [process.env.ORB_MODEL, "llama-3.3-70b-versatile", "openai/gpt-oss-120b", "llama-3.1-8b-instant"].filter(Boolean);

const hits = new Map(); // limite simple par visiteur (meilleur effort)
const MAX_PER_MIN = 10;

function json(statusCode, obj) {
  return { statusCode, headers: { "Content-Type": "application/json" }, body: JSON.stringify(obj) };
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { error: "method" });

  const key = process.env.GROQ_API_KEY;
  if (!key) return json(500, { error: "no_key" });

  const who = event.headers["x-nf-client-connection-ip"] || event.headers["x-forwarded-for"] || "anon";
  const now = Date.now();
  const recent = (hits.get(who) || []).filter((t) => now - t < 60000);
  if (recent.length >= MAX_PER_MIN) return json(429, { error: "rate" });
  recent.push(now);
  hits.set(who, recent);
  if (hits.size > 5000) hits.clear();

  let body;
  try { body = JSON.parse(event.body || "{}"); } catch { return json(400, { error: "bad_json" }); }

  let msgs = (Array.isArray(body.messages) ? body.messages : [])
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .map((m) => ({ role: m.role, content: m.content.slice(0, 400) }))
    .slice(-8);
  while (msgs.length && msgs[0].role !== "user") msgs.shift();
  if (!msgs.length || msgs[msgs.length - 1].role !== "user") return json(400, { error: "no_message" });

  let lastStatus = 0;
  for (const model of MODELS) {
    try {
      const payload = {
        model,
        messages: [{ role: "system", content: SYSTEM }, ...msgs],
        max_tokens: 400,
        temperature: 0.7
      };
      if (model.includes("gpt-oss")) payload.reasoning_effort = "low";
      const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + key },
        body: JSON.stringify(payload)
      });
      lastStatus = r.status;
      if (r.status === 429) return json(429, { error: "rate" });
      if (r.status === 401 || r.status === 403) return json(502, { error: "bad_key" });
      if (!r.ok) continue; // modèle indisponible : on essaie le suivant
      const d = await r.json();
      let reply = ((d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content) || "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
      if (reply) return json(200, { reply });
    } catch (e) {
      lastStatus = -1;
    }
  }
  return json(502, { error: "api_" + lastStatus });
};
