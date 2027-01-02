// Programs for the handover proof. node work.mjs slow|fast|full <log>. Each keeps its own clock, so a blocked write shows as a pause.
import * as fs from 'node:fs'
const [,, kind, log] = process.argv, o = process.stdout; let n = 0, last = Date.now(), worst = 0, at = 0
const note = () => fs.writeFileSync(log, JSON.stringify({ kind, n, worst, worstAt: at, now: Date.now() }))
const beat = () => { const t = Date.now(); if (t - last > worst) { worst = t - last; at = t } last = t }
if (kind === 'full') {
  let keys = ''; o.write('\x1b[?1049h\x1b[?25l'); process.stdin.setRawMode?.(true); process.stdin.on('data', (d) => { keys += d.toString().replace(/[^ -~]/g, ''); draw() })
  const draw = () => { beat(); n++; o.write(`\x1b[H\x1b[44mFULLTOP frame ${n}\x1b[0m\x1b[K\r\n` + Array.from({ length: 8 }, (_, i) => `row${i} \x1b[3${i % 8}m####\x1b[0m\x1b[K`).join('\r\n') + `\r\nKEYS[${keys}]\x1b[K\r\nFULLEND\x1b[K`) }
  draw(); setInterval(draw, 100); setInterval(note, 500)
} else {
  const every = kind === 'slow' ? 25 : 4, per = kind === 'slow' ? 1 : 20
  setInterval(() => { beat(); let s = ''; for (let i = 0; i < per; i++) s += `${kind.toUpperCase()} ${++n} .\r\n`; o.write(s); beat() }, every); setInterval(note, 500)
}
