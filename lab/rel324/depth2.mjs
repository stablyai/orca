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
let k = 0
async function reopen(v) {
  await step(`reopen ${++k} ${v}`, async (n) => {
    await sleep(8000); n.diskBefore = sum(disk()); await d.quit(); swap(v); await sleep(1500)
    await d.start()
    const at = d.app.at
    // The app's main process answers this at once unless it is busy.
    await d.app.page.evaluate(() => { const w = (window.__lat = []); const go = async () => { const t = performance.now(); await window.api.settings.get(); w.push(performance.now() - t); if (w.length < 400) setTimeout(go, 50) }; void go() })
    await d.app.page.evaluate(() => { const w = () => { if ([...document.querySelectorAll('.terminal-pane-root .xterm-rows')].some((e) => e.checkVisibility() && /T\d+.row.8000;/.test(e.textContent))) window.__shownAt = Date.now(); else setTimeout(w, 10) }; w() })
    await d.openProject(); await d.term().waitFor({ timeout: 30000 })
    await d.see(/T\d+ row 8000;/, 30000); n.firstShownMs = (await d.app.page.evaluate(() => window.__shownAt)) - at
    let q = 0, last = cpu(); n.peakMb = 0
    while (q < 4 && Date.now() - at < 90000) { await sleep(500); const c = cpu(); q = c - last < 40 ? q + 1 : 0; last = c; n.peakMb = Math.max(n.peakMb, mb()) }
    n.quietMs = Date.now() - at - 2000; n.mainCpuMs = cpu()
    const w = (await d.app.page.evaluate(() => window.__lat)).slice().sort((a, b) => a - b)
    n.answer = { n: w.length, p50: Math.round(w[w.length >> 1]), p95: Math.round(w[Math.floor(w.length * .95)]), max: Math.round(w.at(-1)) }
    await sleep(3000); await d.clear(); n.daemon = d.wantArm('node').pid
    const l = await count(); n.lines = sum(l); n.shown = l.join(' ')
    n.mbAfter = mb(); n.disk = sum(disk())
    n.log = [...new Set(d.appLog().split('\n').filter((x) => /\[history\]/.test(x)).map((x) => x.replace(/:? [\w-]+::.*/, '').slice(0, 120)))]
    d.log('overlay', v, d.appLog().split('\n').filter((x) => /\[overlay\]/.test(x)).slice(0, 60).map((x) => x.replace('[overlay] ', '')).join(' | '))
    if (v !== 'before') must(n.lines.short === 0, `${n.lines.short} short`)
  })
}
for (const v of ['before', 'before', 'fifo', 'shown', 'before', 'shown', 'fifo', 'fifo', 'before', 'shown', 'before', 'fifo', 'shown']) await reopen(v)
await step('daemon killed, app opened again: history read from disk', async (n) => {
  await d.quit(); const x = d.daemon().list[0]; process.kill(x.pid, 'SIGKILL'); await sleep(1500)
  await d.start(); await d.openProject(); await d.term().waitFor({ timeout: 30000 }); await sleep(12000); await d.clear()
  const l = await count(); n.lines = sum(l); n.disk = sum(disk())
})
await d.quit()
