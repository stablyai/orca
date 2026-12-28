// Pair-mode calibration floors, provenance checks, and neighbouring-pair verdict logic.
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Pair-mode metrics judged against a floors file (same commit, two modes). Info rows are shown, never gated.
export const BACKEND_STALL_LIMIT_MS = 50

export const PAIR_METRICS = [
  { key: 'startMs', label: 'start to usable ms', scenarios: ['start'] },
  { key: 'mainBackendCpuPct', label: 'main+backend CPU %', scenarios: ['idle'] },
  {
    key: 'longTaskMsPerSec',
    label: 'long tasks ms/s',
    scenarios: ['idle', 'typing', 'streaming', 'switch', 'chat-open']
  },
  {
    key: 'stallMaxMs',
    label: 'main stall max ms',
    scenarios: ['idle', 'typing', 'streaming', 'switch', 'chat-open', 'combined-load'],
    backendLimitMs: BACKEND_STALL_LIMIT_MS
  },
  { key: 'switchMs', label: 'workspace switch ms', scenarios: ['switch'] },
  { key: 'chatOpenMs', label: 'chat open ms', scenarios: ['chat-open'] },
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

const round = (value) => (Math.abs(value) >= 100 ? Math.round(value) : Math.round(value * 10) / 10)

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length / 2
  return Number.isInteger(middle)
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[Math.floor(middle)]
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

export function shortHash(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 12)
}

export function describeMachineClass(osModule = os) {
  const cpus = osModule.cpus()
  const model = (cpus[0]?.model ?? 'unknown').trim().replace(/\s+/g, ' ')
  const ramGb = Math.round(osModule.totalmem() / 1024 ** 3)
  return `${process.arch} ${String(cpus.length)}c ${String(ramGb)}GB ${model}`
}

export function floorsHash(floorsObj) {
  return shortHash(JSON.stringify(floorsObj))
}

const isSeedSize = (size) =>
  Boolean(
    size &&
    Number.isInteger(size.workspaces) &&
    size.workspaces >= 0 &&
    Number.isInteger(size.chatTabs) &&
    size.chatTabs >= 0 &&
    Number.isInteger(size.terminalTabs) &&
    size.terminalTabs >= 0
  )

const formatSeedSize = (size) =>
  isSeedSize(size)
    ? `${String(size.workspaces)}w/${String(size.chatTabs)}c/${String(size.terminalTabs)}t`
    : 'missing'

export function extractSeedSize(runs) {
  if (!Array.isArray(runs) || runs.length === 0) {
    return null
  }
  let expected = null
  for (const run of runs) {
    const size = run?.census
      ? {
          workspaces: run.census.workspaces,
          chatTabs: run.census.chatTabs,
          terminalTabs: run.census.terminalTabs
        }
      : null
    if (!isSeedSize(size)) {
      return null
    }
    if (!expected) {
      expected = size
    } else if (
      size.workspaces !== expected.workspaces ||
      size.chatTabs !== expected.chatTabs ||
      size.terminalTabs !== expected.terminalTabs
    ) {
      return null
    }
  }
  return expected
}

/**
 * Validates that a floors file came from a complete, undisturbed normal-against-normal calibration
 * matching this platform, machine class, pair count and seed size; throws naming every difference.
 */
export function validateFloorsFile(
  floorsFile,
  {
    platform = process.platform,
    machineClass = describeMachineClass(),
    pairs,
    seedSize = null,
    requireSeedSize = true
  } = {}
) {
  const diffs = []
  if (floorsFile?.version !== 1) {
    diffs.push(`version (${String(floorsFile?.version ?? 'missing')} != 1)`)
  }
  if (floorsFile?.modes?.old !== 'main' || floorsFile?.modes?.new !== 'main') {
    diffs.push(
      `modes (${String(floorsFile?.modes?.old ?? 'missing')}/${String(floorsFile?.modes?.new ?? 'missing')} != main/main)`
    )
  }
  if (floorsFile?.platform !== platform) {
    diffs.push(`platform (${String(floorsFile?.platform ?? 'missing')} != ${String(platform)})`)
  }
  if (typeof floorsFile?.machineClass !== 'string' || floorsFile.machineClass !== machineClass) {
    diffs.push(
      `machineClass (${String(floorsFile?.machineClass ?? 'missing')} != ${String(machineClass)})`
    )
  }
  if (!Number.isInteger(floorsFile?.pairs) || floorsFile.pairs !== pairs) {
    diffs.push(`pairs (${String(floorsFile?.pairs ?? 'missing')} != ${String(pairs)})`)
  }
  if (!isSeedSize(floorsFile?.seedSize)) {
    diffs.push(`seedSize (${formatSeedSize(floorsFile?.seedSize)} invalid)`)
  } else if (requireSeedSize && !isSeedSize(seedSize)) {
    diffs.push('seedSize (run census missing or inconsistent)')
  } else if (
    seedSize &&
    (floorsFile.seedSize.workspaces !== seedSize.workspaces ||
      floorsFile.seedSize.chatTabs !== seedSize.chatTabs ||
      floorsFile.seedSize.terminalTabs !== seedSize.terminalTabs)
  ) {
    diffs.push(`seedSize (${formatSeedSize(floorsFile.seedSize)} != ${formatSeedSize(seedSize)})`)
  }
  if (floorsFile?.complete !== true) {
    diffs.push(`complete (${String(floorsFile?.complete ?? 'missing')} != true)`)
  }
  if (floorsFile?.undisturbed !== true) {
    diffs.push(`undisturbed (${String(floorsFile?.undisturbed ?? 'missing')} != true)`)
  }
  if (!floorsFile?.floors || typeof floorsFile.floors !== 'object') {
    diffs.push('floors missing')
  }
  if (diffs.length > 0) {
    throw new Error(`floors file rejected: ${diffs.join('; ')}`)
  }
}

/** Loads a calibration JSON file (either standalone floors JSON or a raw gate report). */
export function loadFloorsFile(filePath) {
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  const floorsObj = parsed?.derivedFloors ?? parsed
  if (!floorsObj || typeof floorsObj.floors !== 'object' || floorsObj.floors === null) {
    throw new Error('floors file does not contain a floors object')
  }
  return floorsObj
}

/** Validates a floors file before building/launching; skips comparing seedSize only if custom seed has no receipt. */
export function precheckFloorsFile(
  floorsFile,
  { seedPath, seedReceipt, defaultSeedSize, platform, machineClass, pairs }
) {
  const seedSize = !seedPath
    ? defaultSeedSize
    : seedReceipt?.census
      ? {
          workspaces: seedReceipt.census.workspaces,
          chatTabs: seedReceipt.census.chatTabs,
          terminalTabs: seedReceipt.census.terminalTabs
        }
      : null
  validateFloorsFile(floorsFile, {
    platform,
    machineClass,
    pairs,
    seedSize,
    requireSeedSize: false
  })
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

/** Derives unrounded per-metric floors from normal-against-normal pairs as median(|new_i - old_i|). */
export function deriveFloors(
  runs,
  scenarios,
  {
    metrics = PAIR_METRICS,
    platform = process.platform,
    machineClass = describeMachineClass(),
    modes = { old: 'main', new: 'main' },
    seedSize = extractSeedSize(runs),
    complete = false,
    undisturbed = false
  } = {}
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
      const floor = median(values.map((p) => Math.abs(p.new - p.old)))
      const share = baseline > 0 ? floor / baseline : floor > 0 ? null : 0
      floors[floorMetricKey(scenario, metric.key)] = {
        floor,
        baseline,
        share,
        judged: baseline > 0 ? floor <= baseline * MAX_FLOOR_SHARE : floor === 0
      }
    }
  }
  return {
    version: 1,
    modes: { old: modes.old, new: modes.new },
    platform,
    machineClass,
    pairs: pairs.length,
    seedSize,
    complete: Boolean(complete),
    undisturbed: Boolean(undisturbed),
    floors
  }
}

/** Checks whether a run is eligible to write calibration floors; writes the file or returns reasons. */
export function writeFloorsIfEligible({
  filePath,
  modes,
  runs,
  scenarios,
  rows,
  platform = process.platform,
  machineClass = describeMachineClass()
}) {
  const reasons = []
  if (modes.old !== 'main' || modes.new !== 'main') {
    reasons.push(`modes ${String(modes.old)}/${String(modes.new)} != main/main`)
  }
  const runIncomplete = runs.flatMap((run) => run.incomplete ?? [])
  if (runIncomplete.length > 0) {
    reasons.push(`${String(runIncomplete.length)} run gap(s)`)
  }
  if (rows.some((row) => row.verdict === 'n/a')) {
    reasons.push('missing metric(s)')
  }
  const seedSize = extractSeedSize(runs)
  if (!seedSize) {
    reasons.push('seed size missing or inconsistent across runs')
  }
  const load = machineLoadSummary(runs)
  if (!runs.every((run) => run.machine != null)) {
    reasons.push('machine load not measured')
  } else if (load.incomplete || load.warning) {
    reasons.push(load.incomplete ?? load.warning)
  }
  if (reasons.length > 0) {
    return { derivedFloors: null, wroteFloorsHash: null, reasons }
  }
  const derivedFloors = deriveFloors(runs, scenarios, {
    platform,
    machineClass,
    modes,
    seedSize,
    complete: true,
    undisturbed: true
  })
  const wroteFloorsHash = floorsHash(derivedFloors)
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, `${JSON.stringify(derivedFloors, null, 2)}\n`)
  return { derivedFloors, wroteFloorsHash, reasons: [] }
}

/** Judges neighbouring OLD/NEW pairs using unrounded values against validated floors; rounds for display only. */
export function compareRunsPairs(
  runs,
  scenarios,
  floorsFile = null,
  {
    metrics = PAIR_METRICS,
    platform = process.platform,
    machineClass = describeMachineClass(),
    seedSize = undefined
  } = {}
) {
  const pairs = pairRuns(runs)
  if (floorsFile !== null) {
    const resolvedSeedSize = seedSize === undefined ? extractSeedSize(runs) : seedSize
    validateFloorsFile(floorsFile, {
      platform,
      machineClass,
      pairs: pairs.length,
      seedSize: resolvedSeedSize
    })
  }
  const floorMap = floorsFile?.floors ?? null
  const rows = []
  for (const scenario of scenarios) {
    for (const metric of metrics) {
      if (
        (metric.scenarios && !metric.scenarios.includes(scenario)) ||
        (metric.linuxOnly && platform !== 'linux')
      ) {
        continue
      }
      const readMetricValue = (run) => {
        const win = run?.windows?.[scenario]
        return win?.undriven ? undefined : win?.metrics?.[metric.key]
      }
      // In backend mode, any single main-process block above backendLimitMs (50 ms) is always a FAIL.
      const backendWorst =
        typeof metric.backendLimitMs === 'number'
          ? Math.max(
              -Infinity,
              ...runs
                .filter((run) => run.mode === 'backend')
                .map(readMetricValue)
                .filter(Number.isFinite)
            )
          : -Infinity
      const backendLimitTripped =
        typeof metric.backendLimitMs === 'number' && backendWorst > metric.backendLimitMs
      const pairValues = readPairSeries(pairs, scenario, metric.key)
      if (!pairValues) {
        rows.push({
          scenario,
          metric,
          old: null,
          new: backendLimitTripped ? round(backendWorst) : null,
          diff: null,
          floor: null,
          verdict: backendLimitTripped
            ? `FAIL (>${String(metric.backendLimitMs)} ms in backend)`
            : 'n/a'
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
      const verdict = backendLimitTripped
        ? `FAIL (>${String(metric.backendLimitMs)} ms in backend)`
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
