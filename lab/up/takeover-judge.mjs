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
const LIMIT = {
  drawnMs: { 1: 300, 20: 1000 },
  closedBefore: { 1: 10, 20: 40 },
  closedAfter: { 1: 10, 20: 40 }
}
/** The parts of a reopening in ms; those that end at a mark are counted from the start of the app. */
const split = (r) => {
  const one = (k) => r.calls.find((c) => c.kind === k),
    took = (c) => (c?.answered ? c.answered - c.asked : null)
  const first = r.pane.find((p) => p.reply && p.at <= r.drawnMs + 50),
    full = r.calls.filter((c) => c.full && c.answered && c.asked < r.drawnMs)
  return {
    'service asked at': r.startup.find((s) => s[0] === 'daemon-init-start')?.[1],
    'write file': took(one('exportHandoverState')),
    'read file and rebuild': took(one('importHandoverState')),
    'file MiB': Math.round(((one('importHandoverState')?.file ?? 0) / 1048576) * 10) / 10,
    'service ready at': r.startup.find((s) => s[0] === 'daemon-init-done')?.[1],
    'page loaded at': r.startup.find((s) => s[0] === 'did-finish-load')?.[1],
    'first terminal asked at': r.calls.find((c) => c.kind === 'createOrAttach')?.asked,
    'full reads before drawing': full.length,
    'visible data asked at': first?.asked,
    'visible data took': first ? first.at - first.asked : null,
    'drawing after it': first ? r.drawnMs - first.at : null,
    drawn: r.drawnMs,
    'screen right at': r.marks.right,
    'typing at': r.marks.typed,
    'lines in that data': first?.lines,
    'all terminals fed at': r.pane.findLast((p) => p.reply && p.at < 30000)?.at
  }
}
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
    for (const side of ['same', 'main', 'copy', 'fix']) {
      const parts = of(side)
        .filter((x) => x.marks?.right !== undefined)
        .map((r) => {
          const p = split(r)
          console.log(
            `${r.id}: ${Object.entries(p)
              .map(([k, v]) => `${k} ${v ?? '-'}`)
              .join(', ')}`
          )
          return p
        })
      if (parts.length > 1) {
        console.log(
          `MEDIAN ${side}: ${Object.keys(parts[0])
            .map((k) => `${k} ${Math.round(med(parts.map((p) => p[k] ?? Number.NaN)))}`)
            .join(', ')}`
        )
      }
    }
    // Counted times come from sessions without the look where there are any.
    const plain = whole('fix', false).length === 0
    for (const k of ['drawnMs', 'closedBefore', 'closedAfter']) {
      const pairs = (side) =>
        whole(side, plain)
          .map((x) => [x[k], whole('main', plain).find((y) => y.round === x.round)?.[k]])
          .filter((x) => x[0] && x[1])
      const d = pairs('fix'),
        again = pairs('copy').map((x) => x[0] - x[1])
      if (again.length) {
        console.log(
          `${k}: a second main - main per round ${again.map((x) => x.toFixed(0)).join(' ')}`
        )
      }
      const base = whole('main', plain)
        .map((r) => r[k])
        .filter(Boolean)
      if (d.length) {
        console.log(
          `${k}: median of fix - main per round ${med(d.map((x) => x[0] - x[1])).toFixed(1)} (${d.map((x) => (x[0] - x[1]).toFixed(0)).join(' ')}); main itself ${Math.min(...base)} to ${Math.max(...base)}`
        )
        {
          const i = interval(d.map((x) => x[0] - x[1])),
            limit = LIMIT[k][size]
          console.log(
            `${k}, limit ${limit}: ${i ? `95% interval ${i[0]} to ${i[1]}: ${i[1] <= limit ? 'PASS' : i[0] > limit ? 'FAIL' : 'UNDECIDED'}` : 'UNDECIDED, fewer than 6 pairs'}`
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
