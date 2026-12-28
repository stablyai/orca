// Orca's own processes on Linux for the memory soak: which processes belong to one copy, and one trusted sample.
import fs from 'node:fs'

// A process that vanished mid-read; other read errors are judged by whether the process was already counted.
const GONE = new Set(['ENOENT', 'ESRCH'])

const readOrNull = (read) => {
  try {
    return read()
  } catch (error) {
    if (GONE.has(error?.code)) {
      return null
    }
    throw error
  }
}

/** The /proc reads the census and sampler need; a test swaps in a fake table to inject faults. */
export const linuxProc = {
  pids: () =>
    fs
      .readdirSync('/proc')
      .filter((entry) => /^\d+$/.test(entry))
      .map(Number),
  /** Parent, state and start time, or null once the process is gone. */
  stat: (pid) =>
    readOrNull(() => {
      const text = fs.readFileSync(`/proc/${String(pid)}/stat`, 'utf8')
      // The command name can hold spaces and parens, so fields are read after its closing paren.
      const fields = text.slice(text.lastIndexOf(')') + 2).split(' ')
      return { state: fields[0], ppid: Number(fields[1]), start: fields[19] }
    }),
  /** The executable's path, or null once the process is gone. */
  exe: (pid) => readOrNull(() => fs.readlinkSync(`/proc/${String(pid)}/exe`)),
  /** Whether the process's environment holds this entry, or null once the process is gone. */
  hasEnv: (pid, entry) =>
    readOrNull(() =>
      fs
        .readFileSync(`/proc/${String(pid)}/environ`, 'utf8')
        .split('\0')
        .includes(entry)
    ),
  /** The path with every symlink resolved, as /proc reports an executable, or null when it doesn't exist. */
  realpath: (path) => readOrNull(() => fs.realpathSync(path)),
  /** Proportional set size (+ swapped share) and RSS in MB from one smaps_rollup read, or null once gone. */
  memoryMb: (pid) =>
    readOrNull(() => {
      const rollup = fs.readFileSync(`/proc/${String(pid)}/smaps_rollup`, 'utf8')
      const kb = (field) =>
        Number(new RegExp(`^${field}:\\s+(\\d+)`, 'm').exec(rollup)?.[1] ?? Number.NaN)
      const pssMb = (kb('Pss') + (kb('SwapPss') || 0)) / 1024
      if (!Number.isFinite(pssMb)) {
        throw Object.assign(new Error(`no Pss for ${String(pid)}`), { code: 'ENODATA' })
      }
      const rssKb = kb('Rss')
      return { pssMb, rssMb: Number.isFinite(rssKb) ? rssKb / 1024 : null }
    }),
  /** Proportional set size plus swapped share in MB, or null once the process is gone. */
  pssMb: (pid) => linuxProc.memoryMb(pid)?.pssMb ?? null
}

export class CensusUnsure extends Error {}

/**
 * Orca's own processes Electron doesn't list, for one copy: those running its Electron binary (the terminal
 * daemon, which hosts the chat relays, and other Node children) and each chat's native provider processes
 * (the `orca-provider-exec` the app launches: supervisor and watcher). A process with one of those executables is
 * this copy's when its parent chain reaches main, or, when its parent exited or its parent pid was reused
 * mid-scan, when it carries the copy's own HOME; another copy of the same build fails both and is skipped.
 * Orca never makes its processes undumpable, so a process never counted that answers EACCES isn't Orca's
 * (e.g. a same-user ssh-agent) and is skipped; any other read error leaves the census unsure. So does a read
 * error on a counted process (same pid and start time), or a counted process still running but no longer
 * matched (CensusUnsure).
 */
export class LinuxOrcaCensus {
  constructor(proc = linuxProc) {
    this.proc = proc
    this.known = new Map()
  }

  live(pid) {
    const stat = this.proc.stat(pid)
    return stat !== null && stat.state !== 'Z' ? stat : null
  }

  /** One /proc read: an error on a counted process, or any error but EACCES, makes the census unsure. */
  read(pid, read) {
    try {
      return read()
    } catch (error) {
      // Counted means the same process as before: a pid reused by another process is judged as a new one.
      const knownStart = this.known.get(pid)
      if (knownStart !== undefined) {
        let current
        try {
          current = this.proc.stat(pid)
        } catch {
          current = undefined
        }
        if (current === undefined || current?.start === knownStart) {
          throw new CensusUnsure(
            `counted process ${String(pid)} unreadable: ${String(error?.code ?? error)}`
          )
        }
      }
      // Permission denied is how Linux answers for an undumpable process, which Orca never is; any other error
      // could hide one of Orca's own, so it leaves the census unsure.
      if (error?.code === 'EACCES') {
        return null
      }
      throw new CensusUnsure(`process ${String(pid)} unreadable: ${String(error?.code ?? error)}`)
    }
  }

  /** This copy's unlisted processes as { pid, type, start }. */
  discover({ mainPid, listed, providerExe, home }) {
    const electronExe = this.live(mainPid) ? this.proc.exe(mainPid) : null
    if (!electronExe) {
      throw new CensusUnsure(`main ${String(mainPid)} is not readable`)
    }
    const stats = new Map()
    for (const pid of this.proc.pids()) {
      const stat = this.read(pid, () => this.proc.stat(pid))
      if (stat !== null && stat.state !== 'Z') {
        stats.set(pid, stat)
      }
    }
    const reachesMain = (pid) => {
      const seen = new Set()
      for (let at = pid; at !== undefined && !seen.has(at); at = stats.get(at)?.ppid) {
        if (at === mainPid) {
          return true
        }
        seen.add(at)
      }
      return false
    }
    const found = new Map()
    for (const [pid, stat] of stats) {
      if (pid === mainPid || listed.has(pid)) {
        continue
      }
      const path = this.read(pid, () => this.proc.exe(pid))
      const type =
        path === null
          ? null
          : path === electronExe
            ? 'Node'
            : path === providerExe
              ? 'ProviderExec'
              : null
      if (!type) {
        continue
      }
      if (reachesMain(pid)) {
        found.set(pid, { type, start: stat.start })
        continue
      }
      const marked = this.read(pid, () => this.proc.hasEnv(pid, `HOME=${home}`))
      if (marked) {
        found.set(pid, { type, start: stat.start })
      }
    }
    for (const [pid, start] of this.known) {
      if (found.has(pid) || listed.has(pid)) {
        continue
      }
      if (this.live(pid)?.start === start) {
        throw new CensusUnsure(`Orca process ${String(pid)} is still running but no longer matches`)
      }
      this.known.delete(pid)
    }
    for (const [pid, { start }] of found) {
      this.known.set(pid, start)
    }
    return [...found].map(([pid, entry]) => ({ pid, ...entry }))
  }
}

/**
 * One sample: listed processes plus the census, each read for memory and then checked to be the same process
 * (start time) as when it was found, so a pid freed and reused mid-sample can't stand in for an Orca process.
 * Null with a reason when the sample can't be trusted.
 */
export function measureSample({ proc = linuxProc, census, mainPid, providerExe, home, metrics }) {
  const listed = new Set(metrics.map(({ pid }) => pid))
  let processes
  try {
    // /proc reports an executable's resolved path, so a symlink on the way to the launch path must be resolved too;
    // a missing file can't be running, so its unresolved path is kept.
    const resolvedProviderExe = proc.realpath(providerExe) ?? providerExe
    const found = census.discover({ mainPid, listed, providerExe: resolvedProviderExe, home })
    processes = [
      ...metrics.map(({ pid, type }) => ({ pid, type, start: proc.stat(pid)?.start })),
      ...found
    ]
  } catch (error) {
    if (error instanceof CensusUnsure || (error?.code && !GONE.has(error.code))) {
      return { dropped: String(error.message) }
    }
    throw error
  }
  const byType = {}
  const rssByType = {}
  let total = 0
  let totalRss = 0
  let rssComplete = true
  for (const entry of processes) {
    let reading
    try {
      reading =
        entry.start === undefined
          ? null
          : typeof proc.memoryMb === 'function'
            ? proc.memoryMb(entry.pid)
            : (() => {
                const pssMb = proc.pssMb(entry.pid)
                return pssMb === null ? null : { pssMb, rssMb: null }
              })()
    } catch (error) {
      return {
        dropped: `memory of ${String(entry.pid)} unreadable: ${String(error?.code ?? error)}`
      }
    }
    let after
    try {
      after = proc.stat(entry.pid)
    } catch (error) {
      return {
        dropped: `identity of ${String(entry.pid)} unreadable: ${String(error?.code ?? error)}`
      }
    }
    if (reading === null || after?.start !== entry.start) {
      return { dropped: `process ${String(entry.pid)} exited or was replaced mid-sample` }
    }
    byType[entry.type] = (byType[entry.type] ?? 0) + reading.pssMb
    total += reading.pssMb
    if (typeof reading.rssMb === 'number') {
      rssByType[entry.type] = (rssByType[entry.type] ?? 0) + reading.rssMb
      totalRss += reading.rssMb
    } else {
      rssComplete = false
    }
  }
  return {
    sample: {
      totalMb: Math.round(total),
      exactTotalMb: total,
      ...(rssComplete ? { rssMb: Math.round(totalRss), exactRssMb: totalRss } : {}),
      processes: processes.length,
      processSet: processes
        .map(({ pid, start }) => `${String(pid)}@${String(start)}`)
        .sort()
        .join(','),
      mainPid,
      byType: Object.fromEntries(
        Object.entries(byType).map(([type, mb]) => [type, Math.round(mb)])
      ),
      ...(rssComplete
        ? {
            rssByType: Object.fromEntries(
              Object.entries(rssByType).map(([type, mb]) => [type, Math.round(mb)])
            )
          }
        : {})
    }
  }
}

/**
 * Samples all Orca processes on Linux while load is active (no GC or settle wait): PSS (scored) plus
 * RSS (shown beside it). Prefers a steady-process-set reading, falling back to the median valid sample.
 */
export async function sampleAppMemoryUnderLoad(
  electronApp,
  { sampleCount = 5, intervalMs = 500 } = {}
) {
  if (process.platform !== 'linux') {
    return null
  }
  const census = new LinuxOrcaCensus()
  const samples = []
  const dropped = []
  for (let index = 0; index < sampleCount; index += 1) {
    if (index > 0) {
      await new Promise((resolve) => setTimeout(resolve, intervalMs))
    }
    const state = await electronApp.evaluate(({ app }) => ({
      mainPid: process.pid,
      providerExe: !app.isPackaged
        ? `${app.getAppPath()}/native/provider-exec/.build/${process.platform}-${process.arch}/orca-provider-exec`
        : process.resourcesPath
          ? `${process.resourcesPath}/bin/orca-provider-exec`
          : `${app.getAppPath()}/bin/orca-provider-exec`,
      home: process.env.HOME ?? '',
      metrics: app.getAppMetrics().map((metric) => ({
        pid: metric.pid,
        type: metric.type,
        workingSetKb: metric.memory.workingSetSize
      }))
    }))
    const result = measureSample({ census, ...state })
    if (result.sample) {
      samples.push(result.sample)
    } else {
      dropped.push(result.dropped)
    }
  }
  if (samples.length === 0) {
    return null
  }
  const steady = stableLowest(samples)
  const sampleMb = (entry) => entry.exactTotalMb ?? entry.totalMb
  const chosen =
    steady ?? [...samples].sort((a, b) => sampleMb(a) - sampleMb(b))[Math.floor(samples.length / 2)]
  const exactRss = chosen.exactRssMb ?? chosen.rssMb
  return {
    pssMb: sampleMb(chosen),
    rssMb: typeof exactRss === 'number' ? exactRss : null,
    processes: chosen.processes,
    byType: chosen.byType,
    ...(chosen.rssByType ? { rssByType: chosen.rssByType } : {}),
    droppedSamples: dropped.length
  }
}

const MACHINE_SAMPLE_MS = 10_000
const LINUX_CLK_TCK = 100

function readCompetingCpuSeconds(runHome) {
  if (process.platform !== 'linux') {
    return null
  }
  try {
    const parents = new Map()
    const stats = new Map()
    for (const pid of linuxProc.pids()) {
      try {
        const text = fs.readFileSync(`/proc/${String(pid)}/stat`, 'utf8')
        const fields = text.slice(text.lastIndexOf(')') + 2).split(' ')
        const ppid = Number(fields[1])
        const ticks = Number(fields[11]) + Number(fields[12])
        const start = fields[19]
        if (Number.isFinite(ppid) && Number.isFinite(ticks) && start) {
          parents.set(pid, ppid)
          stats.set(pid, { key: `${String(pid)}@${start}`, seconds: ticks / LINUX_CLK_TCK })
        }
      } catch {
        // Exited or unreadable process.
      }
    }
    const self = process.pid
    const isOurs = (pid) => {
      const seen = new Set()
      for (let at = pid; at !== undefined && at > 1 && !seen.has(at); at = parents.get(at)) {
        if (at === self) {
          return true
        }
        seen.add(at)
      }
      if (!runHome) {
        return false
      }
      try {
        return Boolean(linuxProc.hasEnv(pid, `HOME=${runHome}`))
      } catch {
        // Other users' or root processes answer EACCES on /proc/<pid>/environ and are never ours.
        return false
      }
    }
    const other = new Map()
    for (const [pid, { key, seconds }] of stats) {
      if (!isOurs(pid)) {
        other.set(key, seconds)
      }
    }
    return other
  } catch {
    return null
  }
}

/** Watches competing machine CPU and 1-min load during one run; call the returned stop() to read the summary. */
export function startMachineWatcher(runHome, osModule) {
  const cpus = Math.max(1, osModule.cpus().length)
  const startedAt = Date.now()
  const loads = []
  let previous = readCompetingCpuSeconds(runHome)
  let competingSeconds = previous ? 0 : null
  const sample = () => {
    const load1 = osModule.loadavg()[0]
    if (Number.isFinite(load1)) {
      loads.push(load1)
    }
    if (competingSeconds === null || previous === null) {
      return
    }
    const next = readCompetingCpuSeconds(runHome)
    if (next === null) {
      competingSeconds = null
      return
    }
    for (const [key, seconds] of next) {
      competingSeconds += Math.max(0, seconds - (previous.get(key) ?? 0))
    }
    previous = next
  }
  sample()
  const timer = setInterval(sample, MACHINE_SAMPLE_MS)
  timer.unref?.()
  return () => {
    clearInterval(timer)
    sample()
    const elapsedSec = Math.max(1, (Date.now() - startedAt) / 1_000)
    return {
      cpus,
      load1: loads.length > 0 ? Math.round(Math.max(...loads) * 100) / 100 : null,
      otherCpuCores:
        competingSeconds !== null ? Math.round((competingSeconds / elapsedSec) * 100) / 100 : null
    }
  }
}

/**
 * The lowest of a checkpoint's samples, counting only samples whose process set (pid and start time) matches
 * the sample before or after: a process that started, exited or was replaced inside one scan can't make that
 * scan the low one.
 */
export function stableLowest(samples) {
  let lowest = null
  samples.forEach((sample, index) => {
    const steady = [samples[index - 1], samples[index + 1]].some(
      (neighbour) => neighbour?.processSet === sample.processSet
    )
    if (steady && (lowest === null || sample.totalMb < lowest.totalMb)) {
      lowest = sample
    }
  })
  return lowest
}
