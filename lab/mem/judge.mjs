// node judge.mjs DIR: reads every rows.json below DIR and applies RULE.md.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const T = [0, 12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179]
const rows = readdirSync(process.argv[2], { recursive: true })
  .filter((f) => String(f).endsWith('rows.json'))
  .flatMap((f) => JSON.parse(readFileSync(join(process.argv[2], String(f)), 'utf8')))
const interval = (a) => {
  const m = a.reduce((s, x) => s + x, 0) / a.length
  const sd = Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1))
  const h = ((T[a.length - 1] ?? 2.1) * sd) / Math.sqrt(a.length)
  return { m, lo: m - h, hi: m + h }
}
const show = (v) => `${v.m.toFixed(1)} [${v.lo.toFixed(1)}, ${v.hi.toFixed(1)}]`
const MOMENTS = ['rest', 'output', 'helpers']
const ARMS = ['node', 'node2', 'bun', 'bun2']
const KEYS = {
  deciding: (r) => r.commit + r.fileOnce,
  app: (r) => r.app,
  commit: (r) => r.commit,
  private: (r) => r.priv,
  'file pages': (r) => r.fileOnce,
  'Windows files': (r) => r.windowsFiles,
  'other shared': (r) => r.otherShared,
  handles: (r) => r.handles,
  'daemon private': (r) => r.daemon.priv,
  'daemon shared': (r) => r.daemon.shared,
  'daemon commit': (r) => r.daemon.commit
}
const result = {}
for (const n of [5, 20]) {
  const mine = rows.filter((r) => r.terminals === n)
  const at = (runner, arm, when) =>
    mine.find((r) => r.runner === runner && r.arm === arm && r.when === when)
  const runners = [...new Set(mine.map((r) => r.runner))].filter((r) =>
    ARMS.every((a) => MOMENTS.every((w) => at(r, a, w)))
  )
  console.log(`\n${n} terminals: ${runners.length} whole runners (${runners.join(' ')})`)
  if (runners.length < 2) {
    continue
  }
  for (const w of [...MOMENTS, 'closed']) {
    const keys =
      w === 'closed'
        ? { 'commit given back': (r) => r.commitBack, 'available again': (r) => r.availableBack }
        : KEYS
    console.log(`  ${w}`)
    for (const [k, f] of Object.entries(keys)) {
      const v = runners
        .filter((r) => ARMS.every((a) => at(r, a, w)))
        .map((r) => ARMS.map((a) => f(at(r, a, w))))
      if (v.length < 2) {
        continue
      }
      const mean = (i) => v.reduce((s, x) => s + x[i] + x[i + 1], 0) / v.length / 2
      const value = interval(v.map(([a, b, c, d]) => (c + d - a - b) / 2))
      const noise = interval(v.map(([a, b, c, d]) => (b - a + d - c) / 2))
      result[`${n} ${w} ${k}`] = { value, noise }
      console.log(
        `    ${k.padEnd(18)} node ${mean(0).toFixed(1)}  bun ${mean(2).toFixed(1)}  difference ${show(value)}  noise ${show(noise)}`
      )
    }
  }
  result[n] = runners.length
}
const g = (n, w, k) => result[`${n} ${w} ${k}`]
if (result[5] >= 10 && result[20] >= 5) {
  const quiet = (w, k) => g(5, w, k).noise.lo >= -5 && g(5, w, k).noise.hi <= 5
  const answered = MOMENTS.every((w) => quiet(w, 'deciding') && quiet(w, 'commit'))
  const costs = MOMENTS.some((w) =>
    ['deciding', 'commit'].some((k) => quiet(w, k) && g(5, w, k).value.lo > 5)
  )
  const saves =
    answered &&
    MOMENTS.every(
      (w) =>
        g(5, w, 'deciding').value.hi < -5 &&
        g(5, w, 'app').value.lo <= 5 &&
        g(5, w, 'commit').value.hi <= 5 &&
        g(20, w, 'deciding').value.lo <= 0 &&
        g(20, w, 'commit').value.lo <= 0
    )
  console.log(
    '\nVERDICT',
    costs ? 'COSTS' : saves ? 'SAVES' : 'NO CLEAR SAVING',
    answered ? '' : '(some moments unanswered: too much noise)'
  )
} else {
  console.log('\nNO VERDICT: too few whole runners')
}
