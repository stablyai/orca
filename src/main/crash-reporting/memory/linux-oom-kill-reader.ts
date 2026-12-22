import { readFile } from 'node:fs/promises'
import { isDaemonScopeUnit } from '../../daemon/process-scopes/daemon-cgroup-scope'
import { getKnownLocalDaemonPid } from '../../memory/local-daemon-pid'

// Non-blocking Linux procfs/cgroupfs reader for distinguishing kernel OOM kills from external SIGKILLs.

const CGROUP_V2_MOUNT = '/sys/fs/cgroup'
const BYTES_PER_MB = 1024 * 1024

export type LinuxCgroupLeafKind = 'orca' | 'login-session' | 'root' | 'other'

export type MemoryStallAverages = {
  someAvg10?: number
  someAvg60?: number
  fullAvg10?: number
  fullAvg60?: number
}

export type LinuxCgroupMemoryLimit = {
  dir: string
  maxMB: number
  /** memory.events.local `oom`: this cgroup's own limit was hit (kernel 5.2+), not a descendant's. */
  localOomEvents?: number
}

export type LinuxOomKillCounters = {
  /** Host-wide kernel OOM kills from /proc/vmstat (kernel 4.13+). */
  vmstatOomKill?: number
  /** Resolved cgroup v2 directory for Orca main's counters. */
  cgroupDir?: string
  /** Kills inside Orca main's cgroup v2 subtree from memory.events `oom_kill`. */
  cgroupOomKill?: number
  /** Whole-cgroup OOM kills from memory.events `oom_group_kill`. */
  cgroupOomGroupKill?: number
  cgroupLeafKind?: LinuxCgroupLeafKind
  /** True when the walked chain reached the machine's real root cgroup (not a cgroup namespace root). */
  chainReachesRoot?: boolean
  /** The terminal daemon's cgroup when it runs in a separate scope from Orca main. */
  daemonCgroupPath?: string
  daemonCgroupOomKill?: number
  daemonCgroupOomGroupKill?: number
  /** True when the daemon shares Orca main's cgroup. */
  daemonSharesCgroup?: boolean
  /** Smallest numeric memory.max at or above Orca's cgroup; undefined when unlimited. */
  cgroupMemoryMaxMB?: number
  /** Every limited cgroup at or above Orca's, deepest first. */
  memoryLimits?: LinuxCgroupMemoryLimit[]
  /** True when an ancestor memory.max was unreadable or hidden above a cgroup namespace root. */
  memoryLimitsIncomplete?: boolean
  /** Host PSI from /proc/pressure/memory. */
  hostMemoryPressure?: MemoryStallAverages
  /** Cgroup PSI from <cgroup>/memory.pressure (what systemd-oomd monitors). */
  cgroupMemoryPressure?: MemoryStallAverages
}

type AsyncFileReader = (path: string) => Promise<string | undefined>

type FileReadResult = { kind: 'ok'; content: string } | { kind: 'enoent' } | { kind: 'error' }

async function readRawFileFromDisk(filePath: string): Promise<string> {
  return readFile(filePath, 'utf8')
}

let fileReader: AsyncFileReader = readRawFileFromDisk
let counterPlatform: NodeJS.Platform = process.platform
let cachedDaemon: { pid: number; cgroupPath: string } | null = null

export function setLinuxOomKillFileReaderForTest(
  reader: AsyncFileReader | null,
  platform: NodeJS.Platform = process.platform
): void {
  fileReader = reader ?? readRawFileFromDisk
  counterPlatform = platform
  cachedDaemon = null
}

function isEnoentError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && err.code === 'ENOENT'
}

async function readPseudoFileResult(filePath: string): Promise<FileReadResult> {
  try {
    const content = await fileReader(filePath)
    return content === undefined ? { kind: 'enoent' } : { kind: 'ok', content }
  } catch (err) {
    return isEnoentError(err) ? { kind: 'enoent' } : { kind: 'error' }
  }
}

async function readPseudoFile(filePath: string): Promise<string | undefined> {
  const result = await readPseudoFileResult(filePath)
  return result.kind === 'ok' ? result.content : undefined
}

export function parseKeyedCounter(text: string | undefined, key: string): number | undefined {
  if (text === undefined) {
    return undefined
  }
  for (const line of text.split('\n')) {
    const [name, raw] = line.trim().split(/\s+/)
    if (name === key && raw !== undefined && /^\d+$/.test(raw)) {
      const value = Number(raw)
      return Number.isSafeInteger(value) ? value : undefined
    }
  }
  return undefined
}

/** Unified-hierarchy cgroup v2 path from the `0::/path` line; v1-only hosts have none. */
export function parseCgroupV2Path(procCgroup: string | undefined): string | undefined {
  if (procCgroup === undefined) {
    return undefined
  }
  for (const line of procCgroup.split('\n')) {
    if (line.startsWith('0::')) {
      const relative = line.slice('0::'.length).trim()
      return relative.startsWith('/') ? relative : undefined
    }
  }
  return undefined
}

/** Lines are `some avg10=1.23 avg60=4.56 avg300=0.00 total=123456`. */
export function parseMemoryPressureStall(raw: string | undefined): MemoryStallAverages | undefined {
  if (raw === undefined) {
    return undefined
  }
  const stall: MemoryStallAverages = {}
  for (const line of raw.split('\n')) {
    const [kind, ...fields] = line.trim().split(/\s+/)
    if (kind !== 'some' && kind !== 'full') {
      continue
    }
    for (const field of fields) {
      const [name, rawPercent] = field.split('=')
      if (name !== 'avg10' && name !== 'avg60') {
        continue
      }
      const percent = Number(rawPercent)
      if (Number.isFinite(percent)) {
        stall[`${kind}${name === 'avg10' ? 'Avg10' : 'Avg60'}`] = percent
      }
    }
  }
  return Object.keys(stall).length > 0 ? stall : undefined
}

function cgroupDirForPath(cgroupPath: string): string {
  return `${CGROUP_V2_MOUNT}${cgroupPath === '/' ? '' : cgroupPath}`
}

export function classifyCgroupLeafKind(cgroupPath: string): LinuxCgroupLeafKind {
  const leaf = cgroupPath.split('/').findLast(Boolean)
  if (!leaf) {
    return 'root'
  }
  if (/^session-[^/]+\.scope$/.test(leaf)) {
    return 'login-session'
  }
  return /orca/i.test(leaf) ? 'orca' : 'other'
}

export function cgroupV2AncestorDirs(dir: string): string[] {
  if (dir !== CGROUP_V2_MOUNT && !dir.startsWith(`${CGROUP_V2_MOUNT}/`)) {
    return [dir]
  }
  const dirs = [dir]
  for (let current = dir; current !== CGROUP_V2_MOUNT;) {
    current = current.slice(0, current.lastIndexOf('/'))
    dirs.push(current)
  }
  return dirs
}

async function resolveCgroupV2Dir(
  cgroupPath: string
): Promise<{ dir: string | undefined; chainReachesRoot: boolean }> {
  // Only confirmed ENOENT on mount-root memory.current proves the real root cgroup; EACCES/EIO does not.
  const rootMemCurrent = await readPseudoFileResult(`${CGROUP_V2_MOUNT}/memory.current`)
  const chainReachesRoot = rootMemCurrent.kind === 'enoent'
  const directDir = cgroupDirForPath(cgroupPath)
  if (directDir !== CGROUP_V2_MOUNT) {
    const [events, current] = await Promise.all([
      readPseudoFile(`${directDir}/memory.events`),
      readPseudoFile(`${directDir}/memory.current`)
    ])
    if (events !== undefined || current !== undefined) {
      return { dir: directDir, chainReachesRoot }
    }
  }
  if (rootMemCurrent.kind === 'ok') {
    return { dir: CGROUP_V2_MOUNT, chainReachesRoot: false }
  }
  return { dir: undefined, chainReachesRoot }
}

async function readAncestorMemoryLimits(
  dir: string,
  chainReachesRoot: boolean
): Promise<{ limits: LinuxCgroupMemoryLimit[]; incomplete: boolean }> {
  const ancestors = cgroupV2AncestorDirs(dir)
  let incomplete = !chainReachesRoot
  const limits: LinuxCgroupMemoryLimit[] = []
  const maxReads = await Promise.all(
    ancestors.map(async (ancDir) => {
      if (ancDir === CGROUP_V2_MOUNT && chainReachesRoot) {
        return { ancDir, skip: true as const, raw: undefined }
      }
      return { ancDir, skip: false as const, raw: await readPseudoFile(`${ancDir}/memory.max`) }
    })
  )
  const numericDirs: { ancDir: string; maxMB: number }[] = []
  for (const entry of maxReads) {
    if (entry.skip) {
      continue
    }
    const value = entry.raw?.trim()
    if (value === undefined) {
      incomplete = true
      continue
    }
    if (value === 'max') {
      continue
    }
    if (/^\d+$/.test(value)) {
      numericDirs.push({ ancDir: entry.ancDir, maxMB: Math.round(Number(value) / BYTES_PER_MB) })
    }
  }
  const localEvents = await Promise.all(
    numericDirs.map(({ ancDir }) => readPseudoFile(`${ancDir}/memory.events.local`))
  )
  for (let i = 0; i < numericDirs.length; i += 1) {
    limits.push({
      dir: numericDirs[i].ancDir,
      maxMB: numericDirs[i].maxMB,
      localOomEvents: parseKeyedCounter(localEvents[i], 'oom')
    })
  }
  return { limits, incomplete }
}

async function resolveDaemonCgroupPath(): Promise<string | undefined> {
  if (cachedDaemon) {
    const path = parseCgroupV2Path(await readPseudoFile(`/proc/${cachedDaemon.pid}/cgroup`))
    if (path === cachedDaemon.cgroupPath) {
      return path
    }
    cachedDaemon = null
  }
  const pid = getKnownLocalDaemonPid()
  if (!pid || pid <= 0) {
    return undefined
  }
  const path = parseCgroupV2Path(await readPseudoFile(`/proc/${pid}/cgroup`))
  if (path) {
    cachedDaemon = { pid, cgroupPath: path }
  }
  return path
}

async function readDaemonScopeCounters(
  counters: LinuxOomKillCounters,
  ownPath: string,
  pinnedDaemonPath: string | undefined
): Promise<void> {
  // At process-gone time, read the baseline's pinned scope even if the daemon was killed or respawned.
  const targetPath = pinnedDaemonPath ?? (await resolveDaemonCgroupPath())
  if (!targetPath) {
    return
  }
  if (!pinnedDaemonPath) {
    if (targetPath === ownPath) {
      counters.daemonSharesCgroup = true
      return
    }
    // Reject recycled PIDs in unrelated cgroups.
    if (!isDaemonScopeUnit(targetPath.split('/').at(-1) ?? '')) {
      return
    }
  }
  counters.daemonSharesCgroup = false
  counters.daemonCgroupPath = targetPath
  const events = await readPseudoFile(`${cgroupDirForPath(targetPath)}/memory.events`)
  counters.daemonCgroupOomKill = parseKeyedCounter(events, 'oom_kill')
  counters.daemonCgroupOomGroupKill = parseKeyedCounter(events, 'oom_group_kill')
}

/** `pinnedDaemonCgroupPath`: baseline daemon scope, read by path at process-gone time. */
export async function readLinuxOomKillCounters(
  pinnedDaemonCgroupPath?: string
): Promise<LinuxOomKillCounters | null> {
  if (counterPlatform !== 'linux') {
    return null
  }
  const [vmstatRaw, selfCgroupRaw, hostPsiRaw] = await Promise.all([
    readPseudoFile('/proc/vmstat'),
    readPseudoFile('/proc/self/cgroup'),
    readPseudoFile('/proc/pressure/memory')
  ])
  const counters: LinuxOomKillCounters = {
    vmstatOomKill: parseKeyedCounter(vmstatRaw, 'oom_kill')
  }
  const hostPsi = parseMemoryPressureStall(hostPsiRaw)
  if (hostPsi) {
    counters.hostMemoryPressure = hostPsi
  }
  const cgroupPath = parseCgroupV2Path(selfCgroupRaw)
  if (cgroupPath) {
    counters.cgroupLeafKind = classifyCgroupLeafKind(cgroupPath)
    const { dir, chainReachesRoot } = await resolveCgroupV2Dir(cgroupPath)
    counters.chainReachesRoot = chainReachesRoot
    if (dir) {
      counters.cgroupDir = dir
      const [eventsRaw, cgroupPsiRaw, limitInfo] = await Promise.all([
        readPseudoFile(`${dir}/memory.events`),
        readPseudoFile(`${dir}/memory.pressure`),
        readAncestorMemoryLimits(dir, chainReachesRoot),
        readDaemonScopeCounters(counters, cgroupPath, pinnedDaemonCgroupPath).catch(() => {})
      ])
      counters.cgroupOomKill = parseKeyedCounter(eventsRaw, 'oom_kill')
      counters.cgroupOomGroupKill = parseKeyedCounter(eventsRaw, 'oom_group_kill')
      const cgroupPsi = parseMemoryPressureStall(cgroupPsiRaw)
      if (cgroupPsi) {
        counters.cgroupMemoryPressure = cgroupPsi
      }
      if (limitInfo.limits.length > 0) {
        counters.memoryLimits = limitInfo.limits
        counters.cgroupMemoryMaxMB = Math.min(...limitInfo.limits.map((limit) => limit.maxMB))
      }
      if (limitInfo.incomplete) {
        counters.memoryLimitsIncomplete = true
      }
    } else {
      await readDaemonScopeCounters(counters, cgroupPath, pinnedDaemonCgroupPath).catch(() => {})
    }
  }
  return counters
}
