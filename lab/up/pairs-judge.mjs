// LAB ONLY. node pairs-judge.mjs <dir...>: "Old and new services on either side" in RULE.md. Times are judged by takeover-judge.mjs too, but with the limits named here.
import * as fs from 'node:fs'
import { join } from 'node:path'
import { interval, judged } from './takeover-judge.mjs'
// --rounds=72 for the long run; RULE.md names the count.
const rounds = +(/^--rounds=(\d+)$/.exec(process.argv[2])?.[1] ?? 12),
  dirs = process.argv.slice(2).filter((a) => !a.startsWith('--')),
  // --fit: the sessions whose output the service can keep whole.
  name = process.argv.includes('--fit')
    ? /\d+-(main|fix)-20-nolook-fit\.json$/
    : /\d+-(main|fix|\w+\+\w+)-20-nolook\.json$/
const read = dirs.flatMap((d) =>
  fs
    .readdirSync(d, { recursive: true })
    .filter((f) => name.test(f))
    .map((f) => JSON.parse(fs.readFileSync(join(d, f), 'utf8')))
)
const SCREEN = 50
// [cell with the fix, the same cell with main in its place, sessions of each]
const CELLS = [
  ['v329+fix', 'v329+main', 3],
  ['main+fix', 'main', 3],
  ['fix+main', 'main', 3],
  ['fix+v329', 'main+v329', 3],
  ['fix', 'main', +rounds]
]
const min = (rs, k) => Math.min(...rs.flatMap((r) => r.lines.map((l) => l[k])))
const max = (rs, k) => Math.max(...rs.flatMap((r) => r.lines.map((l) => l[k])))
export const judgeLoss = (fix, main, whole) => {
  const wrong = []
  for (const k of ['before']) {
    if (!(min(fix, k) >= min(main, k) - SCREEN)) {
      wrong.push(`${k} ${min(fix, k)} against ${min(main, k)}`)
    }
  }
  for (const k of ['repeated', 'backward', 'foreign']) {
    if (max(fix, k) > max(main, k)) {
      wrong.push(`${k} ${max(fix, k)} against ${max(main, k)}`)
    }
  }
  for (const r of fix) {
    if (
      r.deadShells ||
      r.lines.length !== 20 ||
      r.lines.some((l) => l.last !== l.written || l.end !== l.written)
    ) {
      wrong.push(`${r.id}: a shell or its last lines`)
    }
    if (whole && r.lines.some((l) => l.missing || l.unbroken < 4900)) {
      wrong.push(`${r.id}: the kept output did not come back`)
    }
  }
  return wrong
}
{
  // The judge must tell these apart.
  const s = (before, unbroken, x = {}) => [
    {
      id: 'x',
      deadShells: 0,
      lines: Array.from({ length: 20 }, () => ({
        before,
        unbroken,
        missing: 0,
        repeated: 0,
        backward: 0,
        foreign: 0,
        last: 9,
        written: 9,
        end: 9,
        ...x
      }))
    }
  ]
  const main = s(1750, 1000)
  const cases = [
    judgeLoss(main, main).length === 0,
    judgeLoss(s(1600, 1000), main).length === 1,
    judgeLoss(s(Number.NaN, 1000), main).length === 1,
    judgeLoss(s(1750, 1000, { repeated: 1 }), main).length === 1,
    judgeLoss(s(1750, 1000, { end: 8 }), main).length === 1,
    judgeLoss(main, main, true).length === 1,
    judgeLoss(s(5054, 5054), main, true).length === 0
  ]
  if (cases.includes(false)) {
    throw new Error(`the judge is wrong in case ${cases.indexOf(false)}`)
  }
}
const med = (a) => a.toSorted((x, y) => x - y)[a.length >> 1]
for (const os of [...new Set(read.map((r) => r.os))].sort()) {
  console.log(`\n== ${os}`)
  const all = read.filter((r) => r.os === os),
    of = (side) => all.filter((r) => r.side === side && r.done)
  for (const r of all.filter((r) => !r.done)) {
    console.log(`STOPPED ${r.id}: ${r.stopped}`)
  }
  for (const [side, base, want] of CELLS) {
    const [f, m] = [of(side), of(base)]
    const label = `LOSS ${side} against ${base}, ${f.length} and ${m.length} sessions`
    if (f.length !== want || m.length < want) {
      console.log(`${label}: NO ANSWER, ${want} wanted`)
      continue
    }
    const wrong = judgeLoss(f, m, side === 'fix')
    const range = (rs, k) => `${min(rs, k)} to ${max(rs, k)}`
    console.log(
      `${label}: ${wrong.length ? `FAIL ${wrong.join('; ')}` : 'PASS'}; from before ${range(f, 'before')} (${range(m, 'before')}), unbroken end ${range(f, 'unbroken')} (${range(m, 'unbroken')})`
    )
  }
  const took = (r) => {
    const [a, b] = ['exportHandoverState', 'importHandoverState'].map((k) =>
      r.calls.find((c) => c.kind === k)
    )
    return a && b?.answered ? b.answered - a.asked : null
  }
  for (const side of new Set(all.map((r) => r.side))) {
    const t = of(side).map(took)
    console.log(
      `takeover itself, ${side}: ${t.length} sessions, median ${med(t)}, ${Math.min(...t)} to ${Math.max(...t)} ms`
    )
  }
  const pairs = of('fix').flatMap((x) => {
    const y = of('main').find((m) => m.round === x.round)
    return y
      ? [
          [
            { ...judged(x), took: took(x) },
            { ...judged(y), took: took(y) }
          ]
        ]
      : []
  })
  for (const [name, k, limit] of [
    ['takeover itself', 'took', 500],
    ['history and drawing', 'history', 1000],
    ['visible terminal drawn', 'drawnMs', 1000],
    ['all 20 filled', 'allMs', 1000],
    ['window block after the first drawing', 'block', 100]
  ]) {
    const d = pairs.map(([a, b]) => a[k] - b[k]),
      i = interval(d)
    const verdict =
      d.length !== +rounds || !i || d.some((v) => !Number.isFinite(v))
        ? 'NO ANSWER'
        : i[1] <= limit
          ? 'PASS'
          : i[0] > limit
            ? 'FAIL'
            : 'UNDECIDED'
    console.log(
      `TIME ${name}, limit ${limit}: ${verdict}, ${i?.join(' to ')}, median ${med(d)}, ${d.length} pairs`
    )
  }
}
