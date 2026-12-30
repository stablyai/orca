// node takeover-judge.mjs [--trial=<sessions expected>] <dir...>: the numbers of "Output kept through a takeover" in RULE.md
import * as fs from 'node:fs'
import { join } from 'node:path'
const trial = +(/^--trial=(\d+)$/.exec(process.argv[2])?.[1] ?? 0)
const all = process.argv.slice(trial ? 3 : 2).flatMap((d) =>
  fs
    .readdirSync(d, { recursive: true })
    .filter((f) => /\d+-(main|copy|fix|same)-\d+(-nolook)?\.json$/.test(f))
    .map((f) => JSON.parse(fs.readFileSync(join(d, f), 'utf8')))
)
const med = (a) => {
  const s = a.toSorted((x, y) => x - y),
    m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}
/** The 95% interval of the median from the sorted values alone (sign test); null below 6 values. */
export const interval = (a) => {
  const s = a.toSorted((x, y) => x - y),
    n = s.length
  let below = 0,
    term = 0.5 ** n,
    k = 0
  while (below + term <= 0.025) {
    below += term
    k++
    term *= (n - k + 1) / k
  }
  return k ? [s[k - 1], s[n - k]] : null
}
const LIMIT = { 1: 300, 20: 1000 }
const flagged = (r) => (r.held ?? []).filter((h) => h.overflowed === true).length
const bad = (r) =>
  r.lines.filter(
    (l) => l.missing || l.repeated || l.backward || l.last !== l.written || l.end !== l.written
  ).length
/** What the rule needs and a record lacks. A session with anything here counts for nothing. */
const lacks = (r) =>
  r.done
    ? [
        r.look !== false && flagged(r) !== r.size && `flag of ${r.size - flagged(r)} terminal(s)`,
        r.look !== false &&
          r.held?.length !== r.size &&
          `one session per terminal (${r.held?.length})`,
        r.lines?.length !== r.size && 'lines of every terminal',
        r.lines?.some((l) => !(l.kept > 0) || !(l.written >= 90000)) && 'line counts',
        ...['drawnMs', 'closedBefore', 'openAfterTakeover', 'closedAfter'].map(
          (k) => !(r[k] > 0) && k
        ),
        r.deadShells === undefined && 'shell count',
        r.side !== 'same' && +r.moved !== r.size && `takeover count (${r.moved})`
      ].filter(Boolean)
    : ['its end']
for (const os of [...new Set(all.map((r) => r.os))].sort()) {
  for (const size of [1, 20]) {
    console.log(`\n== ${os}, ${size} terminal(s)`)
    const of = (side) =>
      all
        .filter((r) => r.os === os && r.size === size && r.side === side)
        .sort((a, b) => a.round - b.round)
    const whole = (side, look = true) =>
      of(side).filter((r) => !lacks(r).length && (r.look !== false) === look)
    for (const side of ['same', 'main', 'copy', 'fix']) {
      for (const r of of(side)) {
        console.log(
          r.done
            ? `${r.id}: overflowed ${r.look === false ? 'not looked' : `${flagged(r)}/${size}`}, moved ${r.moved}, kept ${Math.min(...r.lines.map((l) => l.kept))} to ${Math.max(...r.lines.map((l) => l.kept))}, bad ${bad(r)}, dead ${r.deadShells}, drawn ${r.drawnMs} ms, MiB closed ${r.closedBefore}, after opening ${r.openAfterTakeover}, closed again ${r.closedAfter}`
            : `${r.id}: STOPPED ${r.stopped}`
        )
        if (lacks(r).length) {
          console.log(`  INCOMPLETE, not counted: lacks ${lacks(r).join('; ')}`)
        }
      }
    }
    for (const side of ['main', 'fix']) {
      for (const r of whole(side, false)) {
        const seen = whole(side).find((x) => x.round === r.round)
        if (seen) {
          console.log(
            `${side} round ${r.round}: drawn without the look minus with it ${r.drawnMs - seen.drawnMs} ms`
          )
        }
      }
    }
    for (const side of ['main', 'fix']) {
      for (const r of of(side).filter((x) => x.marks)) {
        const { app, window, service, moved } = r.marks
        console.log(
          `${r.id}: app ${app}, window ${window}, new service ${service}, takeover done ${moved} (took ${moved - service}), drawn ${r.drawnMs} (${r.drawnMs - moved} later)`
        )
      }
    }
    for (const k of ['drawnMs', 'closedBefore', 'closedAfter']) {
      const d = whole('fix')
        .map((x) => [x[k], whole('main').find((y) => y.round === x.round)?.[k]])
        .filter((x) => x[0] && x[1])
      const base = whole('main')
        .map((r) => r[k])
        .filter(Boolean)
      if (d.length) {
        console.log(
          `${k}: median of fix - main per round ${med(d.map((x) => x[0] - x[1])).toFixed(1)} (${d.map((x) => (x[0] - x[1]).toFixed(0)).join(' ')}); main itself ${Math.min(...base)} to ${Math.max(...base)}`
        )
        if (k === 'drawnMs') {
          const i = interval(d.map((x) => x[0] - x[1]))
          console.log(
            `reopening, limit ${LIMIT[size]} ms: ${i ? `95% interval ${i[0]} to ${i[1]}: ${i[1] <= LIMIT[size] ? 'PASS' : i[0] > LIMIT[size] ? 'FAIL' : 'UNDECIDED'}` : 'UNDECIDED, fewer than 6 pairs'}`
          )
        }
      }
    }
  }
}
if (trial) {
  // Only whether every value was measured; not whether the fix works.
  const broken = all.filter((r) => lacks(r).length)
  console.log(`trial: ${all.length} sessions, ${broken.length} unusable ${broken.map((r) => r.id)}`)
  process.exit(all.length === trial && !broken.length ? 0 : 1)
}
