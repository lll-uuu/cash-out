// Cash Out: o que as carteiras do mercado do Brasil fizeram depois da eleição.
//
// Lê as mesmas carteiras que analyze.js estuda (baleias, carteiras novas sinalizadas,
// quem apostou US$ 5.000+ e uma amostra de carteiras comuns), busca no Polymarket toda a
// atividade pública delas DEPOIS do fechamento das urnas (25/10/2026 20:00 UTC) e escreve
// um relatório agregado: quem continuou ativo, quem sumiu, quem sacou o prêmio, para que
// mercados o dinheiro foi (inclusive a eleição espanhola) e como o volume evoluiu por semana.
//
// Como analyze.js, nunca publica endereço de carteira. Todo número é soma ou contagem de um
// grupo, e grupos com menos de MIN_GROUP carteiras são omitidos.
//
// Uso (na raiz do repositório, Node 20+):
//   node scripts/pos-eleicao.js              -> analysis/pos-eleicao.md e analysis/pos-eleicao.json
//   CASHOUT_OFFLINE=1 node scripts/pos-eleicao.js   (refaz o relatório a partir do cache, sem rede)
//   REFRESH=1 node scripts/pos-eleicao.js           (busca tudo de novo, ignorando o cache)
//
// O cache (analysis/pos-eleicao-cache.json) guarda só agregados por carteira, para poder
// interromper e retomar. Não suba esse arquivo se não quiser os endereços no repositório
// público (ele está listado no .gitignore sugerido no fim deste arquivo).

const fs = require("fs");
const path = require("path");

const CLOSE = Date.UTC(2026, 9, 25, 20, 0, 0) / 1000; // urnas fecham: 25/10/2026 17:00 Brasília
const API = "https://data-api.polymarket.com";
const DATA = "data", OUT = "analysis";
const CACHE = path.join(OUT, "pos-eleicao-cache.json");
const OFFLINE = !!process.env.CASHOUT_OFFLINE, REFRESH = !!process.env.REFRESH;
const BIG_USD = 5000, BASELINE = 150, MIN_GROUP = 3, MAX_ITEMS = 5000, ONE_SIDE = 0.9;
const BR_SLUG = "brazil-presidential-election";

const sleep = ms => new Promise(r => setTimeout(r, ms));
const r0 = x => Math.round(x);
const pct = (a, b) => (b ? Math.round((1000 * a) / b) / 10 : 0);
const brl = n => "US$ " + Math.round(n).toLocaleString("pt-BR");
const pc = n => n.toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + "%";
const day = ts => new Date(ts * 1000).toISOString().slice(0, 10);
const weekOf = ts => Math.floor((ts - CLOSE) / (7 * 86400)); // semana 0 = primeiros 7 dias após o fechamento

// Áreas, na mesma lógica de analyze.js, com Espanha e Brasil separados antes das outras eleições.
const AREAS = [
  ["Brasil (eleição 2026)", /brazil-presidential-election/i],
  ["Brasil (outros mercados)", /brazil|brasil|lula|bolsonaro|tarc[ií]sio|caiado|ratinho|zema|selic|ibovespa|\bstf\b|moraes/i],
  ["Espanha", /spain|spanish|españa|espana|psoe|\bpp\b|vox|s[aá]nchez|feij[oó]o|abascal|catalan|moncloa/i],
  ["Política dos EUA", /trump|biden|vance|newsom|harris|senate|house|congress|governor|mayor|republican|democrat|supreme court|midterm|government shutdown|tariff/i],
  ["Guerra e geopolítica", /iran|israel|gaza|hamas|hezbollah|ukraine|russia|putin|zelensky|china|taiwan|strike|ceasefire|war|missile|nato|venezuela|maduro|military/i],
  ["Outras eleições", /election|elect|prime minister|president of|parliament|referendum|vote/i],
  ["Economia", /\bfed\b|interest rate|rates|inflation|cpi|recession|gdp|jobs report|unemployment|s&p|nasdaq|stock|ipo|earnings/i],
  ["Cripto", /bitcoin|btc|ethereum|\beth\b|solana|\bsol\b|crypto|xrp|doge|memecoin|token|airdrop|fdv|up or down/i],
  ["Esporte", /\bvs\.?\b|nfl|nba|mlb|nhl|ufc|premier league|champions league|la liga|serie a|bundesliga|world cup|copa|libertadores|f1|grand prix|tennis|super bowl|\bfc\b|match/i],
  ["Cultura e tecnologia", /oscar|grammy|album|movie|box office|spotify|youtube|tiktok|openai|gpt|ai model|apple|tesla|elon|musk|twitter/i],
];
const areaOf = (slug, title) => (AREAS.find(([, re]) => re.test(slug) || re.test(title)) || ["Outros"])[0];

async function get(url, tries = 5) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { headers: { accept: "application/json" } });
      if (res.status === 429) { await sleep(2500 * (i + 1)); continue; }
      if (!res.ok) throw new Error(res.status + " " + url);
      return await res.json();
    } catch (e) { if (i === tries - 1) throw e; await sleep(1000 * (i + 1)); }
  }
}

// ---------- 1. As carteiras (mesma regra de analyze.js) ----------

function loadWallets() {
  const dir = path.join(DATA, "snapshots");
  const trades = new Map(), anomalies = [];
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith(".json")).sort()) {
    const s = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    for (const [ts, w, u, backs, tx] of s.trades || []) trades.set(`${tx}|${w}|${ts}|${u}|${backs}`, { w, u, backs });
    anomalies.push(...(s.anomalies || []));
  }
  const per = new Map();
  for (const t of trades.values()) {
    const p = per.get(t.w) || { usd: 0, lula: 0, flavio: 0 };
    p.usd += t.u; p[t.backs] += t.u; per.set(t.w, p);
  }
  const an = anomalies.filter(a => per.has(a.wallet));
  const whale = new Set(an.filter(a => a.kind === "whale").map(a => a.wallet));
  const fresh = new Set(an.filter(a => a.kind === "fresh").map(a => a.wallet));
  const big = new Set([...per].filter(([, p]) => p.usd >= BIG_USD).map(([w]) => w));
  const flagged = new Set([...whale, ...fresh, ...big]);
  const rest = [...per.keys()].filter(w => !flagged.has(w)).sort();
  const step = Math.max(1, Math.floor(rest.length / BASELINE));
  const baseline = new Set(rest.filter((_, i) => i % step === 0).slice(0, BASELINE));
  const side = w => { const p = per.get(w); return p.lula / p.usd >= ONE_SIDE ? "lula" : p.flavio / p.usd >= ONE_SIDE ? "flavio" : "dois"; };
  const F = [...flagged];
  const groups = [
    ["Grandes apostadores (todos)", F],
    ["…só Flávio", F.filter(w => side(w) === "flavio")],
    ["…só Lula", F.filter(w => side(w) === "lula")],
    ["…nos dois lados", F.filter(w => side(w) === "dois")],
    ["Baleias", [...whale]],
    ["Carteiras novas sinalizadas", [...fresh]],
    ["…novas que só apostaram em Flávio", [...fresh].filter(w => side(w) === "flavio")],
    ["Amostra de carteiras comuns", [...baseline]],
  ];
  return { per, groups, study: [...new Set([...F, ...baseline])] };
}

// ---------- 2. Atividade de cada carteira depois do fechamento (guardada só como agregado) ----------

async function after(wallet) {
  const r = { at: Math.floor(Date.now() / 1000), n: 0, items: 0, last: null, buyUsd: 0, sellUsd: 0,
    redeemUsd: 0, redeemBrUsd: 0, brSellUsd: 0, nOther: 0, lastOther: null, events: {}, areas: {}, weeks: {}, capped: false };
  // API v2 (a v1 foi aposentada): resposta { data, pagination: { has_more, next_cursor } }, campos em snake_case.
  // O cursor não carrega os filtros (start), então a ordem é decrescente e paramos ao passar do fechamento.
  let cursor = null, seen = 0;
  while (seen < MAX_ITEMS) {
    const res = await get(`${API}/v2/activity?user=${wallet}&start=${CLOSE}&limit=500` + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""));
    const page = res && Array.isArray(res.data) ? res.data : [];
    if (!page.length) break;
    seen += page.length;
    let past = false;
    for (const it of page) {
      if (it.timestamp < CLOSE) { past = true; continue; }
      r.items++;
      r.last = Math.max(r.last || 0, it.timestamp);
      const usd = Number(it.usdc_size) || 0, slug = it.event_slug || it.slug || "?", title = it.title || slug;
      const isBr = slug === BR_SLUG || /brazil-presidential-election/.test(slug);
      if (it.type === "REDEEM") { r.redeemUsd += usd; if (isBr) r.redeemBrUsd += usd; continue; }
      if (it.type !== "TRADE") continue;
      r.n++;
      if (!isBr) { r.nOther++; r.lastOther = Math.max(r.lastOther || 0, it.timestamp); }
      if (it.side === "SELL") { r.sellUsd += usd; if (isBr) r.brSellUsd += usd; } else r.buyUsd += usd;
      const a = areaOf(slug, title);
      r.areas[a] = (r.areas[a] || 0) + usd;
      const e = r.events[slug] || (r.events[slug] = { usd: 0, n: 0, title });
      e.usd += usd; e.n++;
      const wk = weekOf(it.timestamp);
      r.weeks[wk] = (r.weeks[wk] || 0) + usd;
    }
    cursor = res.pagination && res.pagination.next_cursor;
    if (past || !res.pagination || !res.pagination.has_more || !cursor) break;
    if (seen >= MAX_ITEMS) r.capped = true;
    await sleep(150);
  }
  return r;
}

// ---------- 3. Agregados por grupo ----------

function summarize(label, wallets, cache) {
  const H = wallets.map(w => cache[w]).filter(Boolean);
  const n = H.length;
  if (n < MIN_GROUP) return null;
  const active = H.filter(h => h.n > 0);
  const elsewhere = H.filter(h => h.nOther > 0);
  const vol = H.reduce((s, h) => s + h.buyUsd + h.sellUsd, 0);
  const areas = {}, areaWallets = {}, events = {}, weeks = {};
  for (const h of H) {
    for (const [a, u] of Object.entries(h.areas)) { areas[a] = (areas[a] || 0) + u; areaWallets[a] = (areaWallets[a] || 0) + 1; }
    for (const [s, e] of Object.entries(h.events)) {
      const x = events[s] || (events[s] = { title: e.title, usd: 0, wallets: 0 });
      x.usd += e.usd; x.wallets++;
    }
    for (const [k, u] of Object.entries(h.weeks)) weeks[k] = (weeks[k] || 0) + u;
  }
  const areaRows = Object.keys(areas).filter(a => areaWallets[a] >= MIN_GROUP)
    .map(a => ({ area: a, wallets: areaWallets[a], usd: r0(areas[a]), share: pct(areas[a], vol) }))
    .sort((a, b) => b.usd - a.usd);
  const topEvents = Object.values(events).filter(e => e.wallets >= MIN_GROUP)
    .sort((a, b) => b.wallets - a.wallets || b.usd - a.usd).slice(0, 12)
    .map(e => ({ title: e.title, wallets: e.wallets, usd: r0(e.usd) }));
  const lastDays = active.map(h => h.last).sort((a, b) => a - b);
  const quietSince = d => active.filter(h => h.last < Date.now() / 1000 - d * 86400).length;
  return {
    label, wallets: n,
    active: active.length, activePct: pct(active.length, n),
    silent: n - active.length, silentPct: pct(n - active.length, n),
    elsewhere: elsewhere.length, elsewherePct: pct(elsewhere.length, n), // apostaram fora do mercado da eleição do Brasil
    quiet14: quietSince(14), // ativas depois da eleição, mas paradas há 14+ dias
    volume: r0(vol), volumePerActive: active.length ? r0(vol / active.length) : 0,
    redeemed: H.filter(h => h.redeemBrUsd > 0).length, redeemedBrUsd: r0(H.reduce((s, h) => s + h.redeemBrUsd, 0)),
    soldBrAfter: H.filter(h => h.brSellUsd > 0).length,
    spain: { wallets: H.filter(h => (h.areas["Espanha"] || 0) > 0).length, usd: r0(H.reduce((s, h) => s + (h.areas["Espanha"] || 0), 0)) },
    medianLast: lastDays.length ? day(lastDays[Math.floor(lastDays.length / 2)]) : null,
    areas: areaRows, topEvents,
    weeks: Object.entries(weeks).sort((a, b) => a[0] - b[0]).map(([k, u]) => ({ week: +k, from: day(CLOSE + k * 7 * 86400), usd: r0(u) })),
    capped: H.filter(h => h.capped).length,
  };
}

// ---------- 4. Relatório ----------

function markdown(R) {
  const L = [];
  const now = new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
  L.push("# Cash Out: depois da eleição", "");
  L.push(`Atualizado em ${now} (Brasília). Atividade pública no Polymarket desde o fechamento das urnas (${day(CLOSE)} 17:00 Brasília) até agora.`, "");
  L.push(`Nenhum endereço de carteira aparece aqui. Todo número é soma ou contagem de um grupo; grupos com menos de ${MIN_GROUP} carteiras são omitidos.`, "");
  L.push("## Quem continuou apostando", "");
  L.push("| Grupo | Carteiras | Alguma aposta (inclui vender no Brasil) | Apostaram em outros mercados | Sumiram | Paradas há 14+ dias | Volume desde a eleição | Por carteira ativa |", "|---|---:|---:|---:|---:|---:|---:|---:|");
  for (const g of R.groups) L.push(`| ${g.label} | ${g.wallets} | ${g.active} (${pc(g.activePct)}) | ${g.elsewhere} (${pc(g.elsewherePct)}) | ${g.silent} (${pc(g.silentPct)}) | ${g.quiet14} | ${brl(g.volume)} | ${brl(g.volumePerActive)} |`);
  L.push("", "\"Sumiram\" = nenhuma aposta em nenhum mercado desde o fechamento das urnas. Uma carteira que some logo depois de uma eleição é compatível com uma carteira de uso único, mas não prova isso. \"Apostaram em outros mercados\" exclui operações no próprio mercado da eleição do Brasil (por exemplo, vender a posição depois do fechamento).", "");
  L.push("## Quem sacou o prêmio do Brasil", "");
  L.push("| Grupo | Resgataram prêmio do mercado do Brasil | Valor resgatado | Venderam posição no Brasil depois do fechamento |", "|---|---:|---:|---:|");
  for (const g of R.groups) L.push(`| ${g.label} | ${g.redeemed} | ${brl(g.redeemedBrUsd)} | ${g.soldBrAfter} |`);
  L.push("", "## Espanha", "");
  L.push("| Grupo | Carteiras que apostaram em mercados da Espanha | Volume |", "|---|---:|---:|");
  for (const g of R.groups) L.push(`| ${g.label} | ${g.spain.wallets >= MIN_GROUP ? g.spain.wallets : "< " + MIN_GROUP} | ${g.spain.wallets >= MIN_GROUP ? brl(g.spain.usd) : "–"} |`);
  for (const g of R.groups) {
    L.push("", `## ${g.label}: para onde foi o dinheiro`, "");
    if (g.areas.length) {
      L.push("| Área | Carteiras | Volume | % do volume |", "|---|---:|---:|---:|");
      for (const a of g.areas) L.push(`| ${a.area} | ${a.wallets} | ${brl(a.usd)} | ${pc(a.share)} |`);
    } else L.push("Sem volume suficiente para mostrar.");
    if (g.topEvents.length) {
      L.push("", "Mercados com mais carteiras do grupo:", "", "| Mercado | Carteiras | Volume |", "|---|---:|---:|");
      for (const e of g.topEvents) L.push(`| ${e.title.replace(/\|/g, "/")} | ${e.wallets} | ${brl(e.usd)} |`);
    }
    if (g.weeks.length) {
      L.push("", "Volume por semana depois da eleição:", "", "| Semana a partir de | Volume |", "|---|---:|");
      for (const w of g.weeks) L.push(`| ${w.from} | ${brl(w.usd)} |`);
    }
    if (g.capped) L.push("", `_${g.capped} carteira(s) deste grupo têm mais de ${MAX_ITEMS} itens desde a eleição; só os ${MAX_ITEMS} mais recentes entraram._`);
  }
  return L.join("\n") + "\n";
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const { groups, study } = loadWallets();
  const cache = !REFRESH && fs.existsSync(CACHE) ? JSON.parse(fs.readFileSync(CACHE, "utf8")) : {};
  console.log(`${study.length} carteiras para olhar (${Object.keys(cache).length} já no cache)`);
  if (!OFFLINE) {
    let i = 0;
    for (const w of study) {
      i++;
      if (cache[w] && Date.now() / 1000 - cache[w].at < 6 * 3600) continue; // reaproveita buscas das últimas 6 h
      try { cache[w] = await after(w); } catch (e) { console.log("falhou:", e.message); }
      if (i % 25 === 0) { fs.writeFileSync(CACHE, JSON.stringify(cache)); console.log(`${i}/${study.length}`); }
      await sleep(120);
    }
    fs.writeFileSync(CACHE, JSON.stringify(cache));
  }
  const R = { generatedAt: new Date().toISOString(), close: CLOSE, groups: groups.map(([l, ws]) => summarize(l, ws, cache)).filter(Boolean) };
  fs.writeFileSync(path.join(OUT, "pos-eleicao.json"), JSON.stringify(R, null, 1));
  fs.writeFileSync(path.join(OUT, "pos-eleicao.md"), markdown(R));
  console.log("pronto: analysis/pos-eleicao.md");
}

main().catch(e => { console.error(e); process.exit(1); });

// .gitignore sugerido:
//   analysis/pos-eleicao-cache.json
