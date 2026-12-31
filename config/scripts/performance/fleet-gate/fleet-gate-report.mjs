import { createHash } from 'node:crypto'
import os from 'node:os'
import fs from 'node:fs'
// Turns per-run probe snapshots into the OLD vs NEW rate table and its verdict.

// A metric regresses only when every NEW run is worse than every OLD run by more than rel × OLD + abs.
export const METRICS = [
  { key: 'outPerSec', label: 'M→R msg/s', rel: 0.25, abs: 2 },
  { key: 'inPerSec', label: 'R→M msg/s', rel: 0.25, abs: 2 },
  { key: 'noopOutPerSec', label: 'no-op M→R msg/s', rel: 0.25, abs: 1 },
  { key: 'pubsPerSec', label: 'store pubs/s', rel: 0.25, abs: 5, store: true },
  { key: 'noopPubsPerSec', label: 'no-op store pubs/s', rel: 0.25, abs: 2, store: true },
  { key: 'wakeupsPerSec', label: 'subscriber wakeups/s', rel: 0.25, abs: 500, store: true },
  // Same-build runs differed by up to ~60 ms/s on Xvfb, so smaller long-task deltas are noise.
  { key: 'longTaskMsPerSec', label: 'long tasks ms/s', rel: 0.5, abs: 50 },
  { key: 'stalls100', label: 'main stalls >100ms', rel: 0.5, abs: 3 },
  { key: 'stallMaxMs', label: 'main stall max ms', rel: 1, abs: 250 },
  { key: 'mainHeapMb', label: 'main heap MB', rel: 0.15, abs: 50 },
  { key: 'rendererHeapMb', label: 'renderer heap MB', rel: 0.15, abs: 100 },
  // Idle-window gate: combined main and backend idle CPU must stay within base +0.5%.
  { key: 'mainBackendCpuPct', label: 'main+backend CPU %', rel: 0, abs: 0.5, scenarios: ['idle'] },
  {
    key: 'typingEchoP99Ms',
    label: 'typing echo p99 ms',
    rel: 0.5,
    abs: 10,
    scenarios: ['combined-load']
  },
  {
    key: 'rendererBusyPct',
    label: 'renderer busy %',
    rel: 0.25,
    abs: 5,
    scenarios: ['combined-load']
  },
  {
    key: 'framesOver50',
    label: 'frames >50ms',
    rel: 0.5,
    abs: 3,
    scenarios: ['combined-load']
  }
]

// An idle fleet has no reason to talk: above these NEW fails unless OLD (main) is already above them.
export const IDLE_CEILINGS = { outPerSec: 10, noopOutPerSec: 2, pubsPerSec: 20, noopPubsPerSec: 5 }

const round = (value) => (value >= 100 ? Math.round(value) : Math.round(value * 10) / 10)

export function windowMetrics(main, renderer, windowMs) {
  const seconds = windowMs / 1_000
  const rendererBusyPct =
    typeof renderer.taskDurationSec === 'number' && seconds > 0
      ? (renderer.taskDurationSec / seconds) * 100
      : Number.NaN
  return {
    outPerSec: main.out.n / seconds,
    inPerSec: main.in.n / seconds,
    noopOutPerSec: main.out.noop / seconds,
    pubsPerSec: renderer.pubs / seconds,
    noopPubsPerSec: renderer.noop / seconds,
    wakeupsPerSec: renderer.wakeups / seconds,
    longTaskMsPerSec: renderer.longMs / seconds,
    stalls100: main.stalls100,
    stallMaxMs: main.stallMaxMs,
    mainHeapMb: main.heapUsedMb,
    rendererHeapMb: renderer.heapUsedMb,
    mainBackendCpuPct: main.mainBackendCpuPct,
    typingEchoP50Ms: renderer.typingEchoP50Ms,
    typingEchoP95Ms: renderer.typingEchoP95Ms,
    appPssMb: renderer.appPssMb,
    appRssMb: renderer.appRssMb,
    typingEchoP99Ms: renderer.typingEchoP99Ms ?? Number.NaN,
    rendererBusyPct,
    framesOver50: typeof renderer.framesOver50 === 'number' ? renderer.framesOver50 : Number.NaN
  }
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length / 2
  return Number.isInteger(middle)
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[Math.floor(middle)]
}

export function compareRuns(runs, scenarios) {
  const rows = []
  for (const scenario of scenarios) {
    for (const metric of METRICS) {
      if (metric.scenarios && !metric.scenarios.includes(scenario)) {
        continue
      }
      const sample = (run) => {
        const window = run.windows[scenario]
        // An undriven window's numbers are kept for diagnosis but never judged.
        return window?.undriven ? undefined : window?.metrics?.[metric.key]
      }
      // Every scheduled run must have a sample: a dropped NEW run could be the regressed one.
      const missing = runs.filter((run) => !Number.isFinite(sample(run)))
      if (missing.length > 0) {
        const probeMissed =
          metric.store &&
          missing.every(
            (run) =>
              run.storeMeasured === false &&
              run.windows[scenario]?.metrics &&
              !run.windows[scenario].undriven
          )
        rows.push({
          scenario,
          metric,
          old: null,
          new: null,
          verdict: probeMissed ? 'not measured' : 'n/a'
        })
        continue
      }
      const values = (arm) => runs.filter((run) => run.arm === arm).map(sample)
      const oldValues = values('old')
      const newValues = values('new')
      const oldWorst = Math.max(...oldValues)
      const newBest = Math.min(...newValues)
      let verdict = newBest > oldWorst * (1 + metric.rel) + metric.abs ? 'FAIL' : 'ok'
      const ceiling = scenario === 'idle' ? IDLE_CEILINGS[metric.key] : undefined
      if (verdict === 'ok' && ceiling !== undefined && newBest > ceiling) {
        verdict = Math.min(...oldValues) > ceiling ? 'WARN (main over idle ceiling too)' : 'FAIL'
      }
      rows.push({
        scenario,
        metric,
        old: round(median(oldValues)),
        new: round(median(newValues)),
        verdict
      })
    }
  }
  return rows
}

/** Launch bursts are absolute and run on NEW only: any chat that doesn't start fails. */
export function burstRows(bursts) {
  if (bursts.length === 0) {
    return []
  }
  const newBurst = bursts.find((burst) => burst.arm === 'new')
  const metrics = [
    {
      phase: 'mid-turn',
      label: 'mid-turn chats quit',
      read: (burst) => burst.midTurnLaunched,
      bad: (burst) =>
        !(burst.midTurn?.requested > 0) ||
        burst.midTurnLaunched < burst.midTurn.requested ||
        (burst.midTurn.refused?.length ?? 0) > 0
    },
    {
      // Every chat that quit mid-turn must be offered again; a partial resume is the regression this guards.
      phase: 'mid-turn',
      label: 'restart offers',
      read: (burst) => burst.continuation?.offered,
      bad: (burst) => (burst.continuation?.offered ?? 0) < (burst.midTurn?.requested ?? 1)
    },
    {
      phase: 'mid-turn',
      label: 'continuations started',
      read: (burst) => burst.continuationLaunched,
      bad: (burst) =>
        burst.continuationLaunched < (burst.continuation?.offered ?? 0) ||
        (burst.continuation?.problems?.length ?? 0) > 0
    },
    {
      phase: 'cold',
      label: 'cold launches started',
      read: (burst) => burst.coldLaunched,
      bad: (burst) =>
        burst.coldLaunched < (burst.cold?.requested ?? 0) || (burst.cold?.refused?.length ?? 0) > 0
    },
    {
      label: 'ownership refusals',
      read: (burst) => burst.ownershipRefusals,
      bad: (burst) => burst.ownershipRefusals > 0
    }
  ]
  return metrics.map((metric) => {
    // A phase whose batch couldn't be filled has no workload to judge: its rows are n/a (INCOMPLETE), never FAIL.
    // Rows of a full phase, and ownership refusals, are still judged.
    if (metric.phase && newBurst?.undersizedPhases?.includes(metric.phase)) {
      return {
        scenario: 'burst',
        metric: { label: metric.label },
        old: null,
        new: metric.read(newBurst) ?? '—',
        verdict: 'n/a'
      }
    }
    return {
      scenario: 'burst',
      metric: { label: metric.label },
      old: null,
      new: newBurst ? (metric.read(newBurst) ?? '—') : null,
      verdict: !newBurst ? 'n/a' : metric.bad(newBurst) ? 'FAIL' : 'ok'
    }
  })
}

export const PAIR_METRICS = [
  { key: 'startMs', label: 'start to usable ms', scenarios: ['start'] },
  { key: 'actionMs', label: 'workspace switch ms', scenarios: ['switch'] },
  { key: 'actionMs', label: 'chat open ms', scenarios: ['chat-open'] },
  { key: 'mainBackendCpuPct', label: 'main+backend CPU %', scenarios: ['idle'] },
  {
    key: 'longTaskMsPerSec',
    label: 'long tasks ms/s',
    scenarios: ['idle', 'typing', 'streaming', 'switch', 'chat-open']
  },
  { key: 'stallMaxMs', label: 'main stall max ms' },
  {
    key: 'typingEchoP50Ms',
    label: 'typing echo median ms',
    scenarios: ['combined-load'],
    infoOnly: true
  },
  { key: 'typingEchoP95Ms', label: 'typing echo p95 ms', scenarios: ['combined-load'] },
  { key: 'rendererBusyPct', label: 'renderer busy %', scenarios: ['combined-load'] },
  { key: 'framesOver50', label: 'frames >50ms', scenarios: ['combined-load'] },
  { key: 'appPssMb', label: 'app PSS MB', scenarios: ['combined-load'], linuxOnly: true },
  {
    key: 'appRssMb',
    label: 'app RSS MB',
    scenarios: ['combined-load'],
    linuxOnly: true,
    infoOnly: true
  }
]

function judgePair(row, normal, baseline, diff, deltas, spread, incomplete) {
  const { floor, baseline: reference } = normal ?? {}
  if (![floor, reference].every((n) => Number.isFinite(n) && n >= 0)) {
    row.verdict = 'not judged here (no floor)'
    return
  }
  row.floor = round(floor)
  if (incomplete.length) {
    row.verdict = 'INCOMPLETE (workload or probe gap)'
  } else if (floor > Math.min(baseline, reference) * 0.1) {
    row.verdict = 'not judged here (floor > 10%)'
  } else if (spread > 2 * floor && Math.min(...deltas) < 0 && Math.max(...deltas) > 0) {
    row.verdict = 'INCOMPLETE (too noisy)'
  } else if (diff <= floor) {
    row.verdict = 'ok'
  } else {
    row.verdict = deltas.every((d) => d > 0) ? 'FAIL' : 'INCOMPLETE (too noisy)'
  }
}

function reportMainBlocks(runs, scenarios, rows, notes, incomplete) {
  const complete = !incomplete.length && !rows.some((row) => row.verdict === 'n/a')
  for (const mode of new Set(runs.map((r) => r.mode))) {
    const arm = runs.filter((r) => r.mode === mode)
    const start = Math.max(...arm.map((r) => r.startBlock))
    const blocks = scenarios.map((phase) => ({
      phase,
      ms: Math.max(
        ...arm
          .filter((r) => !r.windows[phase]?.undriven)
          .map((r) => r.windows[phase]?.metrics?.stallMaxMs)
          .filter(Number.isFinite)
      )
    }))
    const longest = blocks.sort((a, b) => b.ms - a.ms)[0]
    const measured = Number.isFinite(longest.ms)
      ? `${longest.ms.toFixed(3)} ms in ${longest.phase}`
      : 'unavailable'
    const uncertainty = longest.ms >= 50 && longest.ms <= 60 ? ' (unclear, may be over 50)' : ''
    notes.push(
      `${mode} main timer interval: startup after probe attachment ${start.toFixed(2)} ms (not judged), longest measured ${measured}${uncertainty}`
    )
    if (mode === 'backend' && complete && longest.ms > 60) {
      const metric = { label: 'backend block >50 ms' }
      rows.push({ scenario: longest.phase, metric, verdict: 'FAIL' })
    }
  }
}

export function pairedRows(runs, scenarios, options, notes, incomplete) {
  notes.push(
    'Start runs from spawn to the workspace list and a letter in the workspace title field. Clicks end on target workspace content or the last chat message. Keys end on the letter in drawn terminal rows or composer text. All stop two frames after the DOM update.'
  )
  const cpus = os.cpus()
  const sizes = new Set()
  let busy = false
  for (const { census, machine } of runs) {
    const size = [census?.workspaces, census?.chatTabs, census?.terminalTabs]
    if (!size.every((n) => Number.isInteger(n) && n >= 0)) {
      incomplete.push('Missing seed size')
    }
    sizes.add(JSON.stringify(size))
    busy ||= machine.busy
    if (machine.heavy) {
      incomplete.push('Heavy competing machine load')
    }
  }
  if (sizes.size !== 1 || runs.length !== options.runs * 2) {
    incomplete.push('Inconsistent seed or pair count')
  }
  if (busy) {
    notes.push('Other jobs were active during measurement')
  }
  notes.push(`Proven modes OLD ${options.oldMode} NEW ${options.newMode}`)
  // Only a complete, quiet main/main run can issue a calibration.
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify([
        'v3:main/main:complete:quiet',
        process.platform,
        process.arch,
        cpus[0]?.model,
        cpus.length,
        Math.round(os.totalmem() / 1024 ** 3),
        options.runs,
        // Counts and maxima depend on how long a window lasts.
        options.windowMs,
        options.idleWindowMs,
        ...sizes
      ])
    )
    .digest('hex')
  const calibration = options.floors ? JSON.parse(fs.readFileSync(options.floors, 'utf8')) : null
  if (options.floors && calibration?.fingerprint !== fingerprint) {
    throw new Error('Incompatible calibration')
  }
  const floors = {}
  const rows = []
  // Each arm's nth entry belongs to the nth pair, even on reversed rounds.
  const armValues = (arm, scenario, key) =>
    runs
      .filter((run) => run.arm === arm)
      .map((run) => {
        const window = run.windows[scenario]
        return window?.undriven ? undefined : window?.metrics?.[key]
      })
  for (const scenario of ['start', ...scenarios]) {
    for (const metric of PAIR_METRICS) {
      if (metric.scenarios && !metric.scenarios.includes(scenario)) {
        continue
      }
      if (metric.linuxOnly && process.platform !== 'linux') {
        continue
      }
      if (scenario === 'start' && metric.key !== 'startMs') {
        continue
      }
      const key = `${scenario}.${metric.key}`
      const a = armValues('old', scenario, metric.key)
      const b = armValues('new', scenario, metric.key)
      const values = [...a, ...b]
      if (
        a.length !== options.runs ||
        b.length !== options.runs ||
        !values.every(Number.isFinite)
      ) {
        rows.push({ scenario, metric, verdict: 'n/a' })
        continue
      }
      const deltas = b.map((value, i) => value - a[i])
      const diff = median(deltas)
      const baseline = median(a)
      const row = {
        scenario,
        metric,
        old: round(baseline),
        new: round(median(b)),
        diff: round(diff),
        verdict: 'info'
      }
      rows.push(row)
      if (metric.infoOnly) {
        continue
      }
      floors[key] = { floor: median(deltas.map(Math.abs)), baseline: median(values) }
      const normal = (options.writeFloors ? floors : calibration?.floors)?.[key]
      judgePair(row, normal, baseline, diff, deltas, floors[key].floor, incomplete)
    }
  }
  reportMainBlocks(runs, scenarios, rows, notes, incomplete)
  if (options.writeFloors) {
    if (
      busy ||
      incomplete.length ||
      !rows.length ||
      rows.some((row) => !['ok', 'info'].includes(row.verdict))
    ) {
      incomplete.push('Calibration unavailable')
    } else {
      fs.writeFileSync(options.writeFloors, JSON.stringify({ fingerprint, floors }, null, 2))
    }
  }
  return rows
}

/** result is PASS, FAIL, or INCOMPLETE when a requested workload or probe didn't run (never a silent PASS). */
export function formatTable({ rows, header, notes, incomplete = [] }) {
  const lines = [header]
  const scenarioWidth = Math.max(10, ...rows.map((row) => String(row.scenario).length + 2))
  const paired = rows.some((row) => Object.hasOwn(row, 'diff'))
  const pad = (text, width) => String(text).padEnd(width)
  const formatDiff = (value) =>
    typeof value === 'number' ? `${value > 0 ? '+' : ''}${String(value)}` : '—'
  const widths = paired ? [scenarioWidth, 24, 10, 10, 10, 10] : [scenarioWidth, 22, 10, 10]
  const extraHead = paired ? `${pad('diff', widths[4])}${pad('floor', widths[5])}` : ''
  lines.push(
    `${pad('scenario', widths[0])}${pad('metric', widths[1])}${pad('OLD', widths[2])}${pad('NEW', widths[3])}${extraHead}verdict`
  )
  for (const row of rows) {
    const extra = paired
      ? `${pad(formatDiff(row.diff), widths[4])}${pad(row.floor ?? '—', widths[5])}`
      : ''
    lines.push(
      `${pad(row.scenario, widths[0])}${pad(row.metric.label, widths[1])}${pad(row.old ?? '—', widths[2])}${pad(row.new ?? '—', widths[3])}${extra}${row.verdict}`
    )
  }
  for (const note of notes) {
    lines.push(`note: ${note}`)
  }
  for (const reason of incomplete) {
    lines.push(`incomplete: ${reason}`)
  }
  const failures = rows.filter((row) => row.verdict === 'FAIL')
  const missing = rows.filter((row) => row.verdict === 'n/a')
  const gaps = rows.filter(
    (row) => row.verdict.startsWith('INCOMPLETE') || row.verdict.includes('no floor')
  )
  const open = rows.filter((row) => row.verdict.startsWith('not judged'))
  const result =
    failures.length > 0
      ? 'FAIL'
      : incomplete.length > 0 ||
          missing.length > 0 ||
          gaps.length > 0 ||
          (open.length > 0 && !rows.some((row) => row.verdict === 'ok'))
        ? 'INCOMPLETE'
        : 'PASS'
  const openList = open.map((row) => `${row.scenario} ${row.metric.label}`).join(', ')
  let detail = ''
  if (result === 'FAIL') {
    detail = ` (${failures.map((row) => `${row.scenario} ${row.metric.label}`).join(', ')})`
  } else if (result === 'INCOMPLETE') {
    const gapCount = incomplete.length + missing.length + gaps.length
    detail =
      gapCount > 0
        ? ` (${String(gapCount)} workload, probe, noise or metric gap(s) above${openList ? `; open: ${openList}` : ''})`
        : ` (no metrics judged; open: ${openList})`
  } else if (open.length > 0) {
    detail = ` (open: ${openList})`
  }
  lines.push(`RESULT: ${result}${detail}`)
  return {
    text: lines.join('\n'),
    result,
    open: open.map((row) => `${row.scenario}.${row.metric.key}`)
  }
}
