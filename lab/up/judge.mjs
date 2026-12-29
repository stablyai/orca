// node judge.mjs <dir...>: the numbers of lab/up/RULE.md
import * as fs from 'node:fs'
import { join } from 'node:path'
const all = process.argv.slice(2).flatMap((d) =>
  fs
    .readdirSync(d, { recursive: true })
    .filter((f) => /(^|[\\/])\d+-(q-)?(control|upgrade|up327|reverse|newnew|prev)\.json$/.test(f))
    .map((f) => JSON.parse(fs.readFileSync(join(d, f), 'utf8')))
)
const med = (a) => {
  const s = a.toSorted((x, y) => x - y),
    m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}
for (const os of [...new Set(all.map((r) => r.os))].sort()) {
  const of = (k) => all.filter((r) => r.os === os && r.kind === k).sort((a, b) => a.round - b.round)
  console.log(`\n== ${os}`)
  for (const k of ['control', 'upgrade', 'up327', 'reverse', 'newnew', 'prev']) {
    const s = of(k)
    if (!s.length) {
      continue
    }
    const names = [...new Set(s.flatMap((r) => r.steps.map((x) => x.name)))]
    console.log(
      `${k}: ${s.length} sessions, steps passed ${s.flatMap((r) => r.steps).filter((x) => x.ok).length} of ${s.flatMap((r) => r.steps).length}, stopped ${s.filter((r) => r.stopped).length}`
    )
    for (const n of names) {
      const x = s.map((r) => [r.round, r.steps.find((y) => y.name === n)]).filter((y) => !y[1]?.ok)
      if (x.length) {
        console.log(
          `  FAIL ${n}: ${x.map(([r, y]) => `round ${r} ${y ? y.error.slice(0, 400) : 'not reached'}`).join(' || ')}`
        )
      }
    }
    for (const w of ['heavy', 'paced', 'flood']) {
      console.log(
        `  ${w}: ${s
          .map((r) => {
            const l = r.notes.lines?.[w]
            return l
              ? `${l.missing}/${l.repeated}/${l.backward}${l.last === l.written && l.end === l.written ? '' : ' no end'}${l.coversSwitch ? '' : ' (window after the switch)'}`
              : '-'
          })
          .join('  ')}   (missing/repeated/backward)`
      )
    }
    console.log(
      `  terminal service before -> after: ${s.map((r) => `${r.notes.daemons1?.map((d) => `${d.kind} ${d.app} ${d.pid}`)} -> ${r.notes.switch?.daemons.map((d) => `${d.kind} ${d.app} ${d.pid}`)}`).join(' | ')}`
    )
    console.log(
      `  burst, ms (median of 5): ${s.map((r) => (r.notes.speed ? med(r.notes.speed) : '-')).join(' ')}`
    )
    const e = [...new Set(s.flatMap((r) => r.notes.errors ?? []))]
    if (e.length) {
      console.log(`  log lines: ${e.slice(0, 6).join(' ## ')}`)
    }
  }
  const c = of('control'),
    pairs = of('upgrade')
      .map((u) => [u, c.find((x) => x.round === u.round)])
      .filter(([u, x]) => u.notes.speed && x?.notes.speed)
      .map(([u, x]) => med(u.notes.speed) / med(x.notes.speed))
  if (pairs.length) {
    const v = c.filter((x) => x.notes.speed).map((x) => med(x.notes.speed))
    console.log(
      `speed new / 1.4.326 per round: ${pairs.map((x) => x.toFixed(2)).join(' ')}; median ${med(pairs).toFixed(3)}; 1.4.326 itself varies by ${((Math.max(...v) / Math.min(...v) - 1) * 100).toFixed(0)}%`
    )
  }
}
