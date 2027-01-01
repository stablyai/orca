// LAB ONLY. node signed-judge.mjs <dir>: "Kept output on macOS, signed builds" in RULE.md.
import * as fs from 'node:fs'
import { join } from 'node:path'
const SCREEN = 50,
  CELLS = ['v329+hourly', 'v329+a', 'a+b']
const min = (rs, k) => Math.min(...rs.flatMap((r) => r.lines.map((l) => l[k])))
export const counts = (r) =>
  Boolean(r.done && r.oldJob?.label && r.newJob?.label) &&
  r.old.kind === 'node' &&
  r.service.kind === 'node' &&
  r.old.pid !== r.service.pid
export const wrongs = (r, hourly) => {
  const w = [],
    bad = (c, m) => c && w.push(`${r.id}: ${m}`)
  bad(r.deadShells !== 0, `${r.deadShells} dead shells`)
  bad(r.lines.length !== r.size, `${r.lines.length} terminals`)
  for (const l of r.lines) {
    bad(l.repeated || l.backward || l.foreign, `${l.name} repeated, misplaced or foreign`)
    bad(l.last !== l.written || l.end !== l.written, `${l.name} has not its last lines`)
    bad(!(l.before >= 0), `${l.name} lacks a line from after the opening`)
    if (r.side !== 'v329+hourly') {
      bad(!(l.before >= min(hourly, 'before') - SCREEN), `${l.name} shorter than with the hourly`)
    }
    if (r.side === 'a+b') {
      bad(l.missing !== 0 || !(l.unbroken >= 4900), `${l.name} ${l.unbroken}, missing ${l.missing}`)
    }
  }
  return w
}
{
  const s = (side, x = {}, y = {}) => ({
    id: side,
    side,
    size: 20,
    done: true,
    old: { kind: 'node', pid: 1 },
    service: { kind: 'node', pid: 2 },
    oldJob: { label: 'x' },
    newJob: { label: 'y' },
    deadShells: 0,
    lines: Array.from({ length: 20 }, () => ({
      before: 1000,
      unbroken: 5000,
      missing: 0,
      repeated: 0,
      backward: 0,
      foreign: 0,
      last: 9,
      written: 9,
      end: 9,
      ...x
    })),
    ...y
  })
  const h = [s('v329+hourly', { missing: 7, unbroken: 2000 })]
  const fine = [s('a+b'), s('v329+a', { missing: 7, unbroken: 2000 }), h[0]]
  const faulty = [
    s('a+b', { missing: 1 }),
    s('a+b', { unbroken: 4899 }),
    s('v329+a', { before: 949 }),
    s('v329+a', { repeated: 1 }),
    s('v329+a', { before: Number.NaN }),
    s('v329+hourly', { before: -1 }),
    s('v329+hourly', {}, { deadShells: 1 })
  ]
  if (
    fine.some((r) => wrongs(r, h).length) ||
    faulty.some((r) => !wrongs(r, h).length) ||
    !counts(s('a+b')) ||
    counts(s('a+b', {}, { newJob: { label: null } }))
  ) {
    throw new Error('the judge is wrong')
  }
}
const dir = process.argv[2]
const read = fs
  .readdirSync(dir, { recursive: true })
  .filter((f) => /^\d+-\w+\+\w+-\d+-nolook\.json$/.test(f))
  .sort()
  .map((f) => JSON.parse(fs.readFileSync(join(dir, f), 'utf8')))
/** Each step's length in s and its start after the app's, seen 4 times a second. */
const stepsOf = (name, openedAt) => {
  const f = join(dir, `steps-${name}.json`)
  if (!fs.existsSync(f)) {
    return null
  }
  const w = JSON.parse(fs.readFileSync(f, 'utf8'))
  const what = (a) =>
    /^\S*cp /.test(a)
      ? 'copy'
      : a.includes('--verify')
        ? 'verify'
        : a.includes('-dvvv')
          ? 'read hash'
          : a.includes('--display')
            ? 'read requirement'
            : a.slice(0, 60)
  return {
    steps: w.steps.map(
      (s) =>
        `${what(s.args)} at ${((s.first - openedAt) / 1000).toFixed(1)} for ${((s.last - s.first) / 1000).toFixed(1)}, cpu ${s.cpu}`
    ),
    load: [w.load[0]?.[1], Math.max(...w.load.map((l) => l[1]))],
    cpuSeconds: w.cpuSeconds.slice(0, 10)
  }
}
for (const r of read) {
  const all = (k) => r.lines?.map((l) => l[k]) ?? []
  console.log(
    JSON.stringify({
      id: r.id,
      counts: counts(r),
      old: [r.old?.app, r.old?.kind, r.oldJob?.label],
      new: [r.service?.app, r.service?.kind, r.newJob?.label],
      moved: r.moved,
      dead: r.deadShells,
      unbroken: [Math.min(...all('unbroken')), Math.max(...all('unbroken'))],
      before: [Math.min(...all('before')), Math.max(...all('before'))],
      withGaps: all('missing').filter(Boolean).length,
      drawnMs: r.drawnMs,
      stopped: r.stopped,
      seenAfter: r.stopped && r.seenAfter,
      quiet: r.quiet
    })
  )
  console.log('  first', JSON.stringify(stepsOf(`${r.id}-first`, r.firstOpenAt)))
  console.log('  after', JSON.stringify(stepsOf(r.id, r.openedAt)))
}
const ok = read.filter(counts),
  hourly = ok.filter((r) => r.side === 'v329+hourly')
if (CELLS.some((c) => ok.filter((r) => r.side === c).length !== 3)) {
  console.log('NO ANSWER: not three counting sessions of each')
}
const w = hourly.length
  ? ok.flatMap((r) => wrongs(r, hourly))
  : ['no hourly session to compare with']
console.log(w.length ? `FAIL\n${w.join('\n')}` : 'nothing wrong in the sessions that count')
