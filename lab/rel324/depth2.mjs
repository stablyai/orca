/* The scrollback fix: N long terminals, reopened with the app before and after the change on one daemon. */
import fs from 'node:fs'
import * as d from './drive.mjs'
const { step, run, cells, must, sleep } = d, N = +process.env.N
const swap = (v) => d.sh(`sudo rsync -a --delete /pkg/${v}/ /opt/Orca/`)
const rows = (s, i) => new Set(s.match(new RegExp(`T${i} row \\d+;`, 'g'))).size
const disk = () => {
  const o = {}
  const walk = (p) => { for (const f of fs.readdirSync(p, { withFileTypes: true })) { const q = `${p}/${f.name}`; if (f.isDirectory()) walk(q); else if (/^(checkpoint\.json|output\.log)$/.test(f.name)) { const s = fs.readFileSync(q, 'utf8'); for (const m of s.matchAll(/T(\d+) row (\d+);/g)) (o[m[1]] ??= new Set()).add(m[2]) } } }
  walk(d.UD)
  return Object.values(o).map((x) => x.size)
}
const sum = (a) => ({ n: a.length, min: Math.min(...a), max: Math.max(...a), short: a.filter((x) => x < 4900).length })
const count = async () => {
  const o = []
  for (let i = 0; i < N; i++) {
    await d.pick(i)
    await sleep(500)
    const c = await cells()
    o.push(rows(c.lines.map((l) => l[0]).join('\n'), i))
  }
  return o
}
const cpu = () => { const s = fs.readFileSync(`/proc/${d.app.child.pid}/stat`, 'utf8').split(') ')[1].split(' '); return (+s[11] + +s[12]) * 10 }
const mb = () => Math.round(d.pss(d.app.child.pid) / 102.4) / 10
d.profile()
d.policy('node')
swap('before')
await step(`${N} terminals with 8,000 lines each`, async (n) => {
  await d.start(); await d.openProject(); await d.term().waitFor({ timeout: 30000 }); await sleep(2500); await d.clear()
  n.daemon = d.wantArm('node').pid
  for (let i = 0; i < N; i++) { if (i) await d.newTerminal(500); await run(`clear; seq -f "T${i} row %g;" 1 8000`) }
  const l = await count(); n.lines = sum(l)
  must(n.lines.short === 0, 'short before any restart')
}, { fatal: true })
const watch = () => d.app.page.evaluate(() => {
  const shown = () => [...document.querySelectorAll('.terminal-pane-root .xterm-rows')].find((e) => e.checkVisibility() && /T\d+.row.8000;/.test(e.textContent))
  const w = () => {
    const rows = shown()
    if (!rows) return void setTimeout(w, 10)
    window.__shownAt = Date.now(); window.__gaps = []; window.__echo = []
    let last = performance.now(); const end = last + 5000
    const f = () => { const t = performance.now(); window.__gaps.push(t - last); last = t; if (t < end) requestAnimationFrame(f) }; requestAnimationFrame(f)
    let key = 0
    document.addEventListener('keydown', () => { key = performance.now() }, true)
    new MutationObserver(() => { if (key) { window.__echo.push(performance.now() - key); key = 0 } }).observe(rows, { childList: true, subtree: true, characterData: true })
  }
  w()
})
const overlays = () => d.appLog().split('\n').filter((x) => /\[overlay\]/.test(x)).map((x) => /(attach|read) (\S+) asked (\d+) done \+(\d+) deep (\w+)/.exec(x)).filter(Boolean).map((m) => ({ by: m[1], id: m[2], at: +m[3], ms: +m[4], deep: m[5] === 'true' }))
const m = (a) => [...a].sort((x, y) => x - y)[a.length >> 1]
let k = 0
async function reopen(v) {
  await step(`reopen ${++k} ${v}`, async (n) => {
    await sleep(6000); await d.quit(); swap(v); await sleep(1500)
    await d.start(); const at = d.app.at; await watch()
    // The last workspace opens by itself; a click here would be part of the time.
    await d.see(/T\d+ row 8000;/, 15000).catch(async () => { n.clicked = true; await d.openProject(); await d.see(/T\d+ row 8000;/, 30000) })
    n.first = (await d.app.page.evaluate(() => window.__shownAt)) - at
    await d.clear(); await d.term().click(); for (let i = 0; i < 20; i++) { await d.app.page.keyboard.press('x'); await sleep(100) }
    await d.app.page.keyboard.press('Control+u')
    let q = 0, last = cpu(); n.peakMb = 0
    while (q < 4 && Date.now() - at < 90000) { await sleep(500); const c = cpu(); q = c - last < 40 ? q + 1 : 0; last = c; n.peakMb = Math.max(n.peakMb, mb()) }
    n.quiet = Date.now() - at - 2000; n.cpu = cpu()
    const g = await d.app.page.evaluate(() => ({ gaps: window.__gaps, echo: window.__echo })); n.gapMax = Math.round(Math.max(...g.gaps)); n.gapsOver50 = g.gaps.filter((x) => x > 50).length; n.echoN = g.echo.length; n.echo = Math.round(m(g.echo) * 10) / 10; n.echoMax = Math.round(Math.max(...g.echo))
    const o = overlays(); n.asked = { attach: o.filter((x) => x.by === 'attach').length, read: o.filter((x) => x.by === 'read').length, refused: o.filter((x) => !x.deep).length, instant: o.filter((x) => x.deep && x.ms < 3).length, workMs: o.reduce((s, x) => s + (x.deep ? x.ms : 0), 0), lastDone: Math.max(...o.map((x) => x.at + x.ms)) - at, firstAsk: Math.min(...o.map((x) => x.at)) - at }
    if (k <= 6) fs.writeFileSync(`${d.OUT}/overlay-${k}-${v}.json`, JSON.stringify({ at, shown: n.first, o }))
    await d.clear(); n.daemon = d.wantArm('node').pid
    n.lines = sum(await count())
    if (v === 'next') must(n.lines.short === 0, `${n.lines.short} short`)
  })
}
const B = ['before', 'same', 'next']
for (let r = 0; r < 6; r++) for (let i = 0; i < 3; i++) await reopen(B[(i + r) % 3])
if (N === 12) for (const v of ['before', 'old', 'next']) for (const slow of [1500]) await step(`click ${v}`, async (n) => {
  await sleep(6000); await d.quit(); swap(v); await sleep(1500); process.env.LAB_SLOW = slow; await d.start(); delete process.env.LAB_SLOW; await watch()
  await d.see(/T\d+ row 8000;/, 40000); n.first = (await d.app.page.evaluate(() => window.__shownAt)) - d.app.at
  n.clicks = []
  for (const i of [N - 3, N - 4, 1]) { const t = Date.now(); await d.tabs().nth(i).click(); await d.see(new RegExp(`T${i} row 8000;`), 40000); const ms = Date.now() - t; const c = await cells(); n.clicks.push({ i, ms, rows: rows(c.lines.map((l) => l[0]).join('\n'), i) }) }
  await sleep(8000); const o = overlays(); n.lastDone = Math.max(...o.map((x) => x.at + x.ms)) - d.app.at
})
await d.quit().catch(() => {})
fs.writeFileSync(`${d.OUT}/all.json`, JSON.stringify(d.results)); process.exit(d.results.every((r) => r.ok) ? 0 : 1)
