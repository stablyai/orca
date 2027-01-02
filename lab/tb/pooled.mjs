// node pooled.mjs rows.json rows.json...: normal takeovers of one setup over several runs. Differences are taken only within a run.
import * as fs from 'node:fs'
const q = (a, p) => a.slice().sort((x, y) => x - y)[Math.floor(a.length * p)]
const runs = process.argv
  .slice(2)
  .map((f) =>
    ['main', 'fix'].map((w) =>
      JSON.parse(fs.readFileSync(f, 'utf8')).filter((v) => v.name.endsWith('whole') && v.from === w)
    )
  )
let bad = 0
for (const n of ['4 resumed', 'old: retires']) {
  const at = (v) => Number(v.steps?.find((s) => s.endsWith(` ${n}`))?.split(' ')[0]),
    all = runs.map(([m, x]) => [m.map(at), x.map(at)])
  if (all.flat().some((a) => a.length < 50 || a.some(Number.isNaN))) {
    throw new Error(`${n}: a run lacks whole takeovers`)
  }
  const range = (sets) => {
    const d = sets
        .flatMap(([m, x]) => m.flatMap((a) => x.map((b) => b - a)))
        .toSorted((a, b) => a - b),
      sd = Math.sqrt(
        sets.reduce((s, [m, x]) => s + (m.length * x.length * (m.length + x.length + 1)) / 12, 0)
      ),
      k = Math.max(0, Math.floor(d.length / 2 - 1.96 * sd)),
      main = q(
        sets.flatMap(([m]) => m),
        0.5
      )
    return {
      main,
      mid: d[Math.floor(d.length / 2)],
      lo: d[k],
      hi: d[d.length - 1 - k],
      limit: Math.max(5, 0.1 * main)
    }
  }
  const say = (r) =>
    `difference ${r.mid.toFixed(1)} ms, between ${r.lo.toFixed(1)} and ${r.hi.toFixed(1)}; limit ${r.limit.toFixed(1)}`
  const pooled = range(all),
    ok = pooled.hi <= pooled.limit
  bad += !ok
  console.log(`${n}, pooled: ${say(pooled)}: ${ok ? 'passed' : 'NOT PASSED'}`)
  for (const [i, set] of all.entries()) {
    console.log(
      `  run ${i + 1} alone: ${say(range([set]))}; ${set[0].length} main, median ${q(set[0], 0.5)}; ${set[1].length} fix, median ${q(set[1], 0.5)}`
    )
  }
}
process.exit(bad ? 1 : 0)
