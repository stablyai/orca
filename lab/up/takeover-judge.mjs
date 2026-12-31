// node takeover-judge.mjs [--trial=<sessions expected>] <dir...>: the numbers of "Output kept through a takeover" in RULE.md
import * as fs from 'node:fs'
import { join } from 'node:path'
const trial = +(/^--trial=(\d+)$/.exec(process.argv[2])?.[1] ?? 0)
const read = process.argv
  .slice(2)
  .filter((a) => !a.startsWith('--'))
  .flatMap((d) =>
    fs
      .readdirSync(d, { recursive: true })
      .filter((f) => /\d+-(main|copy|fix|same)-\d+(-nolook)?(-fit|-closed)?\.json$/.test(f))
      .map((f) => JSON.parse(fs.readFileSync(join(d, f), 'utf8')))
  )
/** Sessions that end before the update; they count for memory only. */
const short = read.filter((r) => r.closedOnly),
  all = read.filter((r) => !r.closedOnly)
const opened = process.argv
  .slice(2)
  .filter((a) => !a.startsWith('--'))
  .flatMap((d) =>
    fs
      .readdirSync(d, { recursive: true })
      .filter((f) => /mem-\d+-(main|fix)-(takeover|none)-(loss|fit)\.json$/.test(f))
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
/** The two stretches in which code of the change runs: the takeover itself, and from the first terminal asked for until all are fed and the visible one is drawn. */
const spanOf = (r, end, first) => {
  const asked = r.calls.find((c) => c.kind === 'exportHandoverState')?.asked,
    moved = r.calls.find((c) => c.kind === 'rebindEndpoint')?.answered
  // The new service also lists one folder at its start, before the takeover.
  return asked && moved ? moved - asked + (end - first) + (r.listMs ?? 0) : null
}
const longestBlock = (r, from, to) =>
  Math.max(
    0,
    ...(r.windowBlocks ?? [])
      .filter(([at, ms]) => at + ms > from && at < to)
      .map(([at, ms]) => Math.min(ms, at + ms - from))
  )
/** The 95th percentile (nearest rank) of the new service's folder listing; the span may leave it out only while that is at most 10 ms. */
const listing = (rs) => {
  const v = rs.map((r) => r.listMs).toSorted((a, b) => a - b)
  return v.length && v.every((x) => x >= 0) ? v[Math.ceil(v.length * 0.95) - 1] : null
}
/** What RULE.md judges in a reopening, in ms after the start of the app or as a duration; null when a mark is absent. */
export const judged = (r) => {
  const p = split(r),
    parts = [
      p['write file'],
      p['read file and rebuild'],
      p['visible data took'],
      p['drawing after it']
    ]
  if (parts.some((v) => v === null || v === undefined)) {
    return null
  }
  const fed = new Map()
  for (const c of r.pane) {
    if (c.reply && c.id && !fed.has(c.id)) {
      fed.set(c.id, c.at)
    }
  }
  // A pane that got no data of its own counts from when the app had its output.
  for (const c of r.calls) {
    if (c.full && c.answered && !fed.has(c.session)) {
      fed.set(c.session, c.answered)
    }
  }
  const history = parts.reduce((a, v) => a + v, 0)
  return {
    history,
    rest: r.drawnMs - history,
    drawnMs: r.drawnMs,
    allMs: fed.size >= r.size ? Math.max(...fed.values()) : null,
    restoring: Math.max(...fed.values()) - p['first terminal asked at'],
    span: spanOf(r, Math.max(...fed.values(), r.drawnMs), p['first terminal asked at']),
    block: longestBlock(r, r.drawnMs, Math.max(...fed.values())),
    blockInAll: longestBlock(r, p['first terminal asked at'], Math.max(...fed.values()))
  }
}
/** The four numbers of all pairs as fix minus main; returns [verdict, explanation]. */
export const judgeReopening = (pairs, limit) => {
  const d = (k) => pairs.map(([a, b]) => a[k] - b[k]),
    [history, rest, drawn, every] = ['history', 'rest', 'drawnMs', 'allMs'].map((k) =>
      interval(d(k))
    )
  if (!history) {
    return ['UNDECIDED', 'fewer than 6 pairs']
  }
  // Work moved out of the measured parts counts too.
  const moved = rest[0] > 0 ? med(d('rest')) : 0,
    [low, high] = history.map((v) => v + moved)
  const text = `history parts and drawing ${low} to ${high}${moved ? ` (with ${moved} from the rest)` : ''}, full time ${drawn.join(' to ')}, all terminals ${every.join(' to ')}`
  return [
    low > limit || drawn[0] > limit || every[0] > limit
      ? 'FAIL'
      : high <= limit
        ? 'PASS'
        : 'UNDECIDED',
    text
  ]
}
/** Between the two states of each system with 20 terminals, in MiB. */
const ABOVE = { darwin: 165, linux: 200, win32: 150 }
/** Chance that the fix has at least `a` of its `n` in the higher state if it is no likelier there than main (b of m). */
export const chance = (a, n, b, m) => {
  const choose = (x, y) =>
    y < 0 || y > x
      ? 0
      : Array.from({ length: y }, (_, i) => (x - i) / (y - i)).reduce((p, v) => p * v, 1)
  let p = 0
  for (let k = a; k <= Math.min(n, a + b); k++) {
    p += (choose(n, k) * choose(m, a + b - k)) / choose(n + m, a + b)
  }
  return p
}
/** Memory before the update, 20 terminals: compared within each of its two states, and how often each occurs. */
export const judgeStates = (fix, main, limit, above = ABOVE.darwin) => {
  const [fh, mh] = [fix, main].map((l) => l.filter((v) => v > above)),
    [fl, ml] = [fix, main].map((l) => l.filter((v) => v <= above))
  const p = chance(fh.length, fix.length, mh.length, main.length)
  const apart = [
    [fl, ml],
    [fh, mh]
  ].map(([a, b]) => (a.length && b.length ? med(a) - med(b) : null))
  const text = `lower state fix ${fl.length} main ${ml.length}, apart ${apart[0]?.toFixed(1) ?? '-'}; higher fix ${fh.length} main ${mh.length}, apart ${apart[1]?.toFixed(1) ?? '-'}; chance ${p.toFixed(3)}`
  if (fix.length < 6 || main.length < 6) {
    return ['UNDECIDED', `fewer than 6 each; ${text}`]
  }
  if (p < 0.05 || apart.some((v) => v !== null && v > limit)) {
    return ['FAIL', text]
  }
  // A state only the fix was seen in has nothing to be compared with.
  return [(fl.length && !ml.length) || (fh.length && !mh.length) ? 'UNDECIDED' : 'PASS', text]
}
{
  // The judge must tell these apart.
  const of = (h, rest, all) => ({ history: h, rest, drawnMs: h + rest, allMs: all }),
    run = (f, m) =>
      judgeReopening(
        Array.from({ length: 8 }, (_, i) => [f(i), m(i)]),
        1000
      )[0]
  const main = (i) => of(500 + i, 3000 + i, 9000)
  const low = [123, 124, 125, 126, 124, 123],
    high = [202, 205, 207, 209, 204, 206]
  const cases = [
    [run(main, main), 'PASS'],
    [run((i) => of(1700 + i, 3000 + i, 9000), main), 'FAIL'],
    [run((i) => of(i % 2 ? 1700 : 500, 3000 + i, 9000), main), 'UNDECIDED'],
    [run((i) => of(1200 + i, 3500 + i, 9000), main), 'FAIL'],
    [run((i) => of(500 + i, 3000 + i, 10500), main), 'FAIL'],
    [judgeStates([...low, ...high], [...low, ...high], 40)[0], 'PASS'],
    [judgeStates(high, low, 40)[0], 'FAIL'],
    [judgeStates([...high, 124, 125], [...low, 203, 204], 40)[0], 'PASS'],
    [judgeStates([...low, 203], low, 40)[0], 'UNDECIDED'],
    [judgeStates([...low, ...high.map((v) => v + 60)], [...low, ...high], 40)[0], 'FAIL']
  ]
  const off = cases.findIndex(([got, want]) => got !== want)
  if (off !== -1) {
    throw new Error(`the judge is wrong in case ${off}: ${cases[off]}`)
  }
}
/** What the user feels between the first drawing and the moment every terminal has its data. */
const felt = (r) => {
  const { allMs } = judged(r) ?? {},
    within = (l) =>
      (l ?? []).filter(([at, v]) => v !== null && at >= r.drawnMs && at <= allMs).map(([, v]) => v),
    max = (l) => (l.length ? Math.max(...l) : 0),
    keys = within(r.keys),
    lines = within(r.shownAfter)
  // A block that began before the drawing counts as far as it lies after it.
  const blocks = (l) =>
    max(
      (l ?? [])
        .filter(([at, ms]) => at + ms > r.drawnMs && at < allMs)
        .map(([at, ms]) => Math.min(ms, at + ms - r.drawnMs))
    )
  return {
    'app blocked at most': blocks(r.blocks),
    'window blocked at most': blocks(r.windowBlocks),
    'key median': keys.length ? med(keys) : Number.NaN,
    'key at most': max(keys),
    'line shown after, median': lines.length ? med(lines) : Number.NaN,
    'line shown after, at most': max(lines),
    keys: keys.length,
    'keys lost': r.keysLost,
    // In the whole 5 s of typing.
    'keys over 500': (r.keys ?? []).filter(([, v]) => v > 500).length
  }
}
/** What came back, and how long that took per MiB from the first terminal asked for to the last fed. */
const restored = (r) => {
  const rows = r.lines.reduce((n, l) => n + l.kept, 0),
    mib = (rows * 36) / 1048576,
    ms = judged(r).allMs - split(r)['first terminal asked at']
  return {
    rows,
    'MiB of text': +mib.toFixed(2),
    'restoring ms': ms,
    'ms per MiB': Math.round(ms / mib)
  }
}
const flagged = (r) => (r.held ?? []).filter((h) => h.overflowed === true).length
const bad = (r) =>
  r.lines.filter(
    (l) =>
      l.missing ||
      l.foreign ||
      l.repeated ||
      l.backward ||
      l.last !== l.written ||
      l.end !== l.written
  ).length
/** What the rule needs and a record lacks. A session with anything here counts for nothing. */
const lacks = (r) =>
  r.done
    ? [
        !r.fit &&
          r.look !== false &&
          flagged(r) !== r.size &&
          `flag of ${r.size - flagged(r)} terminal(s)`,
        r.look !== false &&
          r.held?.length !== r.size &&
          `one session per terminal (${r.held?.length})`,
        r.lines?.length !== r.size && 'lines of every terminal',
        !(r.side === 'same' || judged(r)?.allMs) && 'the times of a reopening',
        r.lines?.some((l) => !(l.kept > 0) || !(l.written >= (r.fit ? 40000 : 90000))) &&
          'line counts',
        ...['drawnMs', 'closedBefore', 'openAfterTakeover', 'closedAfter'].map(
          (k) => !(r[k] > 0) && k
        ),
        r.deadShells === undefined && 'shell count',
        r.side !== 'same' && +r.moved !== r.size && `takeover count (${r.moved})`
      ].filter(Boolean)
    : ['its end']
for (const os of [...new Set(all.map((r) => r.os))].sort()) {
  for (const [size, fit] of [
    [1, false],
    [20, false],
    [20, true]
  ]) {
    console.log(`\n== ${os}, ${size} terminal(s)${fit ? ', output that fits' : ''}`)
    const of = (side) =>
      all
        .filter((r) => r.os === os && r.size === size && Boolean(r.fit) === fit && r.side === side)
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
    for (const [what, f] of [
      ['FELT', felt],
      ['RESTORED', restored]
    ]) {
      for (const side of ['main', 'copy', 'fix']) {
        const list = of(side)
          .filter((r) => r.keys && !lacks(r).length)
          .map(f)
        if (list.length) {
          console.log(
            `${what} ${side}, median [worst]: ${Object.keys(list[0])
              .map(
                (k) => `${k} ${med(list.map((x) => x[k]))} [${Math.max(...list.map((x) => x[k]))}]`
              )
              .join(', ')}`
          )
        }
      }
    }
    // Counted times come from sessions without the look where there are any.
    const plain = whole('fix', false).length === 0
    for (const other of ['fix', 'copy']) {
      const pairs = whole(other, plain)
        .map((x) => [judged(x), judged(whole('main', plain).find((y) => y.round === x.round) ?? x)])
        .filter(([a, b]) => a && b && a !== b)
      if (pairs.length) {
        for (const k of ['history', 'rest', 'drawnMs', 'allMs']) {
          const d = pairs.map(([a, b]) => a[k] - b[k])
          console.log(`${other} - main, ${k}: median ${med(d)} (${d.join(' ')})`)
        }
        const [verdict, why] = judgeReopening(pairs, LIMIT.drawnMs[size])
        const verdictOf = (d, limit) => {
          const i = interval(d)
          return `${!i ? 'UNDECIDED' : i[1] <= limit ? 'PASS' : i[0] > limit ? 'FAIL' : 'UNDECIDED'}, ${i ? `${i[0]} to ${i[1]}` : 'fewer than 6 pairs'}, median ${med(d)}`
        }
        if (size === 20) {
          console.log(
            `WINDOW BLOCK ${other}, once the first terminal is drawn, limit 100: ${verdictOf(
              pairs.map(([a, b]) => a.block - b.block),
              100
            )}; over the whole restore, information: median ${med(pairs.map(([a, b]) => a.blockInAll - b.blockInAll))}`
          )
        }
        const lists = [...all, ...opened].filter((r) => r.os === os && r.done),
          p95 = listing(lists)
        const unlisted =
          p95 === null || p95 > 10
            ? 'NO ANSWER, the folder listing took too long or is missing: '
            : ''
        if (fit) {
          console.log(
            `FOLDER LISTING of the new service, limit 10 ms: 95th percentile ${p95?.toFixed(2) ?? 'not measured in every session'}, most ${Math.max(...lists.map((r) => r.listMs)).toFixed(2)}, ${lists.length} sessions`
          )
          const spans = pairs.filter(([a, b]) => a.span !== null && b.span !== null)
          console.log(
            `SPAN OF THE CHANGE ${other}, output that fits, limit 300${os.startsWith('darwin') ? '' : ' (information)'}: ${unlisted}${verdictOf(
              spans.map(([a, b]) => a.span - b.span),
              300
            )}, ${spans.length} pairs`
          )
        }
        const restoring = pairs.map(([a, b]) => a.restoring - b.restoring)
        console.log(
          `INFORMATION ${other} - main, from the first terminal asked for to the last fed: median ${med(restoring)}, interval ${interval(restoring)?.join(' to ')}`
        )
        if (fit) {
          const i = interval(pairs.map(([a, b]) => a.allMs - b.allMs))
          const verdict = !i
            ? 'UNDECIDED'
            : i[0] > 300
              ? 'FAIL'
              : i[1] <= 300
                ? 'PASS'
                : 'UNDECIDED'
          console.log(
            `NOT SLOWER ${other}, output that fits, all terminals, limit 300${os.startsWith('darwin') ? ' (information, too noisy to decide)' : ''}: ${unlisted}${verdict}, ${i?.join(' to ') ?? 'fewer than 6 pairs'}${i && i[0] > 0 ? '; slower than main beyond chance' : ''}`
          )
        }
        console.log(`REOPENING ${other}, limit ${LIMIT.drawnMs[size]}: ${verdict}, ${why}`)
      }
    }
    const byState = !fit && size === 20 && /^(darwin|linux|win32)/.test(os)
    if (byState) {
      const before = (sides) =>
        short
          .filter((r) => r.os === os && r.done && sides.includes(r.side))
          .map((r) => r.closedBefore)
      // main and its copy, the same build, are the baseline together.
      console.log(
        `MEMORY before the update, by state, fix: ${judgeStates(before(['fix']), before(['main', 'copy']), LIMIT.closedBefore[size], ABOVE[os.split('-')[0]]).join(', ')}`
      )
    }
    for (const k of byState
      ? ['drawnMs', 'closedAfter']
      : ['drawnMs', 'closedBefore', 'closedAfter']) {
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
            `${k}, limit ${limit}${k === 'drawnMs' ? ' (guard only)' : ''}: ${i ? `95% interval ${i[0]} to ${i[1]}: ${i[1] <= limit ? 'PASS' : i[0] > limit ? 'FAIL' : 'UNDECIDED'}` : 'UNDECIDED, fewer than 6 pairs'}`
          )
        }
      }
    }
  }
}
/** Limits in MiB for the service of the fix with loss against main without: both hold the same rows. Set in RULE.md. */
const OPEN = { settled: 40, held: 10 }
for (const os of [...new Set(opened.map((r) => r.os))].sort()) {
  console.log(`\n== ${os}, memory of the open app, 20 terminals`)
  const of = (key) =>
    opened
      .filter((r) => r.os === os && r.done && `${r.side} ${r.how} ${r.kind}` === key)
      .map((r) => ({ round: r.round, settled: r.settled, held: r.openLook.after, r }))
  for (const key of new Set(opened.map((r) => `${r.side} ${r.how} ${r.kind}`))) {
    const l = of(key)
    if (l.length) {
      console.log(
        `${key}: ${l.length} sessions, settled ${med(l.map((x) => x.settled))}, after a collection ${med(l.map((x) => x.held))}, kept output at most ${Math.max(...l.map((x) => x.r.openLook.heldMiB))} MiB, peak ${med(l.map((x) => x.r.peak.mib))} [${Math.max(...l.map((x) => x.r.peak.mib))}], back after ${med(l.map((x) => x.r.peak.until ?? 0))} s [${Math.max(...l.map((x) => x.r.peak.until ?? 0))}]`
      )
    }
  }
  const main = of('main takeover fit')
  for (const k of ['settled', 'held']) {
    const d = of('fix takeover loss').flatMap((x) => {
      const y = main.find((m) => m.round === x.round)
      return y ? [x[k] - y[k]] : []
    })
    const i = interval(d)
    console.log(
      `OPEN APP ${k}, fix with loss - main without, limit ${OPEN[k] ?? 'not set'}: ${!i || OPEN[k] === null ? 'UNDECIDED' : i[1] <= OPEN[k] ? 'PASS' : i[0] > OPEN[k] ? 'FAIL' : 'UNDECIDED'}, ${i ? i.map((v) => v.toFixed(1)).join(' to ') : `${d.length} pairs`}`
    )
  }
}
if (trial && process.argv[1] === import.meta.filename) {
  // Only whether every value was measured; not whether the fix works.
  const broken = [
    ...all.filter((r) => lacks(r).length),
    ...[...short, ...opened].filter((r) => !r.done)
  ]
  console.log(
    `trial: ${read.length + opened.length} sessions, ${broken.length} unusable ${broken.map((r) => r.id)}`
  )
  process.exit(read.length + opened.length === trial && !broken.length ? 0 : 1)
}
