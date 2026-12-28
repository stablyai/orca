// Turns per-run probe snapshots into the OLD vs NEW rate table and its verdict.
import fs from 'node:fs'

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

// Pair-mode metrics judged against a floors file (same commit, two modes). Info rows are shown, never gated.
export const PAIR_METRICS = [
  { key: 'mainBackendCpuPct', label: 'main+backend CPU %', scenarios: ['idle'] },
  {
    key: 'longTaskMsPerSec',
    label: 'long tasks ms/s',
    scenarios: ['idle', 'typing', 'streaming', 'switch']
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

// A floor above this share of the baseline marks the metric "not judged here" on that machine.
export const MAX_FLOOR_SHARE = 0.1

// An idle fleet has no reason to talk: above these NEW fails unless OLD (main) is already above them.
export const IDLE_CEILINGS = { outPerSec: 10, noopOutPerSec: 2, pubsPerSec: 20, noopPubsPerSec: 5 }

const round = (value) => (Math.abs(value) >= 100 ? Math.round(value) : Math.round(value * 10) / 10)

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
    typingEchoP50Ms: renderer.typingEchoP50Ms ?? Number.NaN,
    typingEchoP95Ms: renderer.typingEchoP95Ms ?? Number.NaN,
    typingEchoP99Ms: renderer.typingEchoP99Ms ?? Number.NaN,
    rendererBusyPct,
    framesOver50: typeof renderer.framesOver50 === 'number' ? renderer.framesOver50 : Number.NaN,
    appPssMb: typeof renderer.appPssMb === 'number' ? renderer.appPssMb : Number.NaN,
    appRssMb: typeof renderer.appRssMb === 'number' ? renderer.appRssMb : Number.NaN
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

function pairRuns(runs) {
  const byPair = new Map()
  for (let index = 0; index < runs.length; index += 1) {
    const run = runs[index]
    const key = Number.isInteger(run.pair) ? run.pair : Math.floor(index / 2)
    const entry = byPair.get(key) ?? { old: null, new: null }
    entry[run.arm] = run
    byPair.set(key, entry)
  }
  return [...byPair.entries()].sort((a, b) => a[0] - b[0]).map(([, entry]) => entry)
}

export function floorMetricKey(scenario, key) {
  return `${scenario}.${key}`
}

/**
 * Derives per-metric floors from normal-against-normal pairs of the same pair count: the floor is
 * median(|new_i - old_i|), which bounds the judged statistic (median of pair differences) over all
 * sign permutations without being inflated by a single outlier pair.
 */
export function loadFloorsFile(filePath) {
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  const floorsObj = parsed?.derivedFloors ?? parsed
  if (!floorsObj || typeof floorsObj.floors !== 'object' || floorsObj.floors === null) {
    throw new Error(`${filePath} does not contain a floors object`)
  }
  return floorsObj
}

const WARN_OTHER_CPU_SHARE = 0.1
const HEAVY_OTHER_CPU_SHARE = 0.25
const WARN_LOAD_PER_CPU = 0.5
const HEAVY_LOAD_PER_CPU = 0.75

/** Summarizes competing machine load across runs: one warning note on moderate load, incomplete on heavy load. */
export function machineLoadSummary(runs) {
  const machineRuns = runs.filter((entry) => entry.machine)
  const over = (otherShare, loadPerCpu) =>
    machineRuns.filter(({ machine }) =>
      machine.otherCpuCores !== null
        ? machine.otherCpuCores >= machine.cpus * otherShare
        : (machine.load1 ?? 0) >= machine.cpus * loadPerCpu
    )
  const describe = (list, prefix) => {
    const others = list
      .map(({ machine }) => machine.otherCpuCores)
      .filter((value) => typeof value === 'number')
    const worstLoad = Math.max(...list.map(({ machine }) => machine.load1 ?? 0))
    const cpuNote =
      others.length > 0 ? `other jobs up to ${String(Math.max(...others))} cores, ` : ''
    return `${prefix} ${String(list.length)} of ${String(machineRuns.length)} run(s) (${cpuNote}load ${String(worstLoad)} on ${String(list[0].machine.cpus)} CPUs)`
  }
  const heavy = over(HEAVY_OTHER_CPU_SHARE, HEAVY_LOAD_PER_CPU)
  if (heavy.length > 0) {
    return { incomplete: describe(heavy, 'machine busy during') }
  }
  const busy = over(WARN_OTHER_CPU_SHARE, WARN_LOAD_PER_CPU)
  return busy.length > 0 ? { warning: describe(busy, 'machine had other jobs running in') } : {}
}

/** Formats the report header, notes, incomplete list and optional floors output for run-fleet-gate. */
export function buildGateReport(args) {
  const { oldSha, newSha, modes, hasModes, backendRuntime, options, windowScenarios } = args
  const { runs, bursts, chatMemory, soak, rows, derivedFloors, seed, hot } = args
  const census = runs.find((entry) => entry.census)?.census
  const notes = [...new Set(runs.flatMap((entry) => entry.notes))]
  const incomplete = [
    ...new Set(
      [...runs, ...bursts, ...chatMemory, ...soak].flatMap((entry) =>
        entry.incomplete.map((reason) => `${String(entry.arm)} ${String(reason)}`)
      )
    )
  ]
  if (hasModes) {
    const load = machineLoadSummary(runs)
    if (load.incomplete) {
      incomplete.push(load.incomplete)
    } else if (load.warning) {
      notes.push(load.warning)
    }
    if (options.writeFloors && derivedFloors) {
      notes.push(`wrote floors to ${options.writeFloors}`)
    }
  }
  for (const name of windowScenarios) {
    const drivenNotes = [
      ...new Set(runs.map((entry) => entry.windows[name]?.driven?.note).filter(Boolean))
    ]
    notes.push(`${name}: ${drivenNotes.join(' / ')}`)
  }
  const modeLabel = (arm) => (modes[arm] ? ` (${modes[arm]})` : '')
  const proven = (arm) =>
    [...new Set(runs.filter((r) => r.arm === arm).map((r) => r.mode ?? 'missing'))].join(',') ||
    'n/a'
  const header = [
    `FLEET GATE  OLD ${oldSha.slice(0, 11)}${modeLabel('old')}  NEW ${newSha.slice(0, 11)}${modeLabel('new')}  ${windowScenarios.length > 0 ? `${String(options.runs)} ${options.runs === 1 ? 'pair' : 'runs each (alternating)'}` : 'NEW-only checks'}  ${args.hostname} ${args.platform} ${args.virtualDisplay ? 'Xvfb' : 'hidden window, no paint'}`,
    ...(hasModes
      ? [
          `proven modes: old=${proven('old')}, new=${proven('new')}${backendRuntime ? `; backend-runtime=${backendRuntime}` : ''}`
        ]
      : []),
    `census (read back after settle): ${census ? `${String(census.workspaces)} workspaces, ${String(census.chatTabs)} chat tabs, ${String(census.terminalTabs)} terminal tabs, ${String(census.agentPanes)} agent panes` : 'n/a'}; seed ${seed.receipt ? `synthetic, built by ${String(seed.receipt.builtBy).slice(0, 11)}` : String(options.seed)}`,
    `hot-path files: ${hot.length}${options.force && hot.length === 0 ? ' (forced)' : ''}`
  ].join('\n')
  return { census, incomplete, ...formatTable({ rows, header, notes, incomplete }) }
}

function readPairSeries(pairs, scenario, metricKey) {
  const read = (run) => {
    const win = run?.windows?.[scenario]
    return win?.undriven ? undefined : win?.metrics?.[metricKey]
  }
  const values = pairs.map(({ old: o, new: n }) => ({ old: read(o), new: read(n) }))
  return values.length > 0 && values.every((p) => Number.isFinite(p.old) && Number.isFinite(p.new))
    ? values
    : null
}

/** Derives per-metric floors from normal-against-normal pairs as median(|new_i - old_i|). */
export function deriveFloors(
  runs,
  scenarios,
  { metrics = PAIR_METRICS, platform = process.platform, hostname = '' } = {}
) {
  const pairs = pairRuns(runs)
  const floors = {}
  for (const scenario of scenarios) {
    for (const metric of metrics) {
      if (
        metric.infoOnly ||
        (metric.scenarios && !metric.scenarios.includes(scenario)) ||
        (metric.linuxOnly && platform !== 'linux')
      ) {
        continue
      }
      const values = readPairSeries(pairs, scenario, metric.key)
      if (!values) {
        continue
      }
      const baseline = median(values.flatMap((p) => [p.old, p.new]))
      const floor = round(median(values.map((p) => Math.abs(p.new - p.old))))
      const share =
        baseline > 0 ? Math.round((floor / baseline) * 1_000) / 1_000 : floor > 0 ? null : 0
      floors[floorMetricKey(scenario, metric.key)] = {
        floor,
        baseline: round(baseline),
        share,
        judged: baseline > 0 ? floor <= baseline * MAX_FLOOR_SHARE : floor === 0
      }
    }
  }
  return { version: 1, pairs: pairs.length, platform, hostname, floors }
}

/** Judges neighbouring OLD/NEW pairs against calibrated floors: FAIL, ok, INCOMPLETE (too noisy), or not judged. */
export function compareRunsPairs(
  runs,
  scenarios,
  floorsFile = null,
  { metrics = PAIR_METRICS, platform = process.platform } = {}
) {
  const pairs = pairRuns(runs)
  const floorMap = floorsFile?.floors ?? null
  const pairCountMismatch =
    floorsFile && Number.isInteger(floorsFile.pairs) && floorsFile.pairs !== pairs.length
  const rows = []
  for (const scenario of scenarios) {
    for (const metric of metrics) {
      if (
        (metric.scenarios && !metric.scenarios.includes(scenario)) ||
        (metric.linuxOnly && platform !== 'linux')
      ) {
        continue
      }
      const pairValues = readPairSeries(pairs, scenario, metric.key)
      if (!pairValues) {
        rows.push({
          scenario,
          metric,
          old: null,
          new: null,
          diff: null,
          floor: null,
          verdict: metric.infoOnly ? 'info' : 'n/a'
        })
        continue
      }
      const oldMedian = median(pairValues.map((p) => p.old))
      const newMedian = median(pairValues.map((p) => p.new))
      const diffs = pairValues.map((p) => p.new - p.old)
      const medianDiff = median(diffs)
      if (metric.infoOnly) {
        rows.push({
          scenario,
          metric,
          old: round(oldMedian),
          new: round(newMedian),
          diff: round(medianDiff),
          floor: null,
          verdict: 'info'
        })
        continue
      }
      const entry = floorMap?.[floorMetricKey(scenario, metric.key)]
      const floor = typeof entry === 'number' ? entry : entry?.floor
      const verdict = pairCountMismatch
        ? `not judged here (floors for ${String(floorsFile.pairs)} pairs)`
        : !Number.isFinite(floor) || floor < 0
          ? 'not judged here (no floor)'
          : entry?.judged === false ||
              (oldMedian > 0 ? floor > oldMedian * MAX_FLOOR_SHARE : floor > 0)
            ? 'not judged here (floor > 10%)'
            : medianDiff <= floor
              ? 'ok'
              : diffs.every((delta) => delta > 0)
                ? 'FAIL'
                : 'INCOMPLETE (too noisy)'
      rows.push({
        scenario,
        metric,
        old: round(oldMedian),
        new: round(newMedian),
        diff: round(medianDiff),
        floor: Number.isFinite(floor) ? round(floor) : null,
        verdict
      })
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
  const noisy = rows.filter((row) => row.verdict.startsWith('INCOMPLETE'))
  const missing = rows.filter((row) => row.verdict === 'n/a')
  const open = rows.filter((row) => row.verdict.startsWith('not judged'))
  const judged = rows.filter(
    (row) => row.verdict === 'ok' || row.verdict === 'FAIL' || row.verdict.startsWith('INCOMPLETE')
  )
  const result =
    failures.length > 0
      ? 'FAIL'
      : incomplete.length > 0 ||
          missing.length > 0 ||
          noisy.length > 0 ||
          (open.length > 0 && judged.length === 0)
        ? 'INCOMPLETE'
        : 'PASS'
  const openList = open.map((row) => `${row.scenario} ${row.metric.label}`).join(', ')
  let detail = ''
  if (result === 'FAIL') {
    detail = ` (${failures.map((row) => `${row.scenario} ${row.metric.label}`).join(', ')})`
  } else if (result === 'INCOMPLETE') {
    const gapCount = incomplete.length + missing.length + noisy.length
    detail =
      gapCount > 0
        ? ` (${String(gapCount)} workload, probe, noise or metric gap(s) above${open.length > 0 ? `; open: ${openList}` : ''})`
        : ` (no metrics judged; open: ${openList})`
  } else if (open.length > 0) {
    detail = ` (open: ${openList})`
  }
  lines.push(`RESULT: ${result}${detail}`)
  return {
    text: lines.join('\n'),
    result,
    open: open.map((row) => floorMetricKey(row.scenario, row.metric.key))
  }
}
