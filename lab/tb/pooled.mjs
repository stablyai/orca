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
    sets = runs.map(([m, x]) => [m.map(at), x.map(at)])
  if (sets.flat().some((a) => a.length !== 50 || a.some(Number.isNaN))) {
    throw new Error(`${n}: not 50 whole takeovers a side in every run`)
  }
  const d = sets
      .flatMap(([m, x]) => m.flatMap((a) => x.map((b) => b - a)))
      .toSorted((a, b) => a - b),
    sd = Math.sqrt(
      sets.reduce((s, [m, x]) => s + (m.length * x.length * (m.length + x.length + 1)) / 12, 0)
    ),
    k = Math.max(0, Math.floor(d.length / 2 - 1.96 * sd)),
    limit = Math.max(
      5,
      0.1 *
        q(
          sets.flatMap(([m]) => m),
          0.5
        )
    ),
    hi = d[d.length - 1 - k]
  bad += !(hi <= limit)
  console.log(
    `${n}: difference ${d[Math.floor(d.length / 2)].toFixed(1)} ms, between ${d[k].toFixed(1)} and ${hi.toFixed(1)}; limit ${limit.toFixed(1)}: ${hi <= limit ? 'passed' : 'NOT PASSED'}; median by run ${sets.map(([m, x]) => `main ${q(m, 0.5)} fix ${q(x, 0.5)}`).join(', ')}`
  )
}
process.exit(bad ? 1 : 0)
