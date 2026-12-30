// node takeover-judge.mjs [--trial] <dir...>: the numbers of "Output kept through a takeover" in RULE.md
import * as fs from 'node:fs'
import { join } from 'node:path'
const trial = process.argv[2] === '--trial'
const all = process.argv.slice(trial ? 3 : 2).flatMap((d) =>
  fs
    .readdirSync(d, { recursive: true })
    .filter((f) => /\d+-(main|fix|same)-\d+\.json$/.test(f))
    .map((f) => JSON.parse(fs.readFileSync(join(d, f), 'utf8')))
)
const med = (a) => {
  const s = a.toSorted((x, y) => x - y),
    m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}
const flagged = (r) =>
  new Set((r.takes ?? []).filter((t) => t.overflowed === 'true').map((t) => t.session)).size
const bad = (r) =>
  r.lines.filter(
    (l) => l.missing || l.repeated || l.backward || l.last !== l.written || l.end !== l.written
  ).length
/** What the rule needs and a record lacks. A session with anything here counts for nothing. */
const lacks = (r) =>
  r.done
    ? [
        flagged(r) !== r.size && `flag of ${r.size - flagged(r)} terminal(s)`,
        new Set((r.takes ?? []).map((t) => t.session)).size !== r.size &&
          'one session per terminal',
        r.watch?.asked !== r.takes?.length && 'an answer to every read',
        (r.takes ?? []).some((t) => t.overflowed === null) && 'a flag in every reply',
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
    const whole = (side) => of(side).filter((r) => !lacks(r).length)
    for (const side of ['same', 'main', 'fix']) {
      for (const r of of(side)) {
        console.log(
          r.done
            ? `${r.id}: overflowed ${flagged(r)}/${size}, moved ${r.moved}, kept ${Math.min(...r.lines.map((l) => l.kept))} to ${Math.max(...r.lines.map((l) => l.kept))}, bad ${bad(r)}, dead ${r.deadShells}, drawn ${r.drawnMs} ms, MiB closed ${r.closedBefore}, after opening ${r.openAfterTakeover}, closed again ${r.closedAfter}`
            : `${r.id}: STOPPED ${r.stopped}`
        )
        if (lacks(r).length) {
          console.log(`  INCOMPLETE, not counted: lacks ${lacks(r).join('; ')}`)
        }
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
      }
    }
  }
}
if (trial) {
  // Only whether every value was measured; not whether the fix works.
  const broken = all.filter((r) => lacks(r).length)
  console.log(`trial: ${all.length} sessions, ${broken.length} unusable ${broken.map((r) => r.id)}`)
  process.exit(all.length === 6 && !broken.length ? 0 : 1)
}
