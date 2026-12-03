import { createHash } from 'node:crypto'
import type { CrashReportDetailValue } from '../../../shared/crash-reporting/crash-reporting'
import {
  GENERIC_PROCESS_NAME_AGENTS,
  recognizeAgentProcess
} from '../../../shared/agent-status/process/agent-process-recognition'
import {
  collectSubtree,
  executableBasename,
  windowsStartTimeMs,
  type ProcIndex,
  type ProcRow
} from '../../memory/process-index'
import { claimPtyProcessTrees } from '../../memory/pty-process-trees'
import type { PtyRegistration } from '../../memory/pty-registry'

export type CrashReportDetails = Record<string, CrashReportDetailValue>

export const PTY_TREE_MEMORY_KEY_PREFIX = 'ptyTreeMemoryPreGone'
const TOP_PROCESS_COUNT = 3
const MAX_ANCESTORS = 12
const BYTES_PER_MB = 1024 * 1024

const toMB = (bytes: number): number => Math.round(Math.max(0, bytes) / BYTES_PER_MB)

function sumMemory(rows: readonly ProcRow[]): { memory: number; commit: number | null } {
  let memory = 0
  let commit: number | null = 0
  for (const row of rows) {
    memory += row.memory
    // One unreadable counter makes the total unknown, not smaller.
    commit = commit === null || row.privateMemory === undefined ? null : commit + row.privateMemory
  }
  return { memory, commit }
}

function addMemoryDetails(
  details: CrashReportDetails,
  label: string,
  total: { memory: number; commit: number | null }
): void {
  details[`${PTY_TREE_MEMORY_KEY_PREFIX}${label}MemoryMB`] = toMB(total.memory)
  if (total.commit !== null) {
    details[`${PTY_TREE_MEMORY_KEY_PREFIX}${label}CommitMB`] = toMB(total.commit)
  }
}

/** One linear pass keeping the largest few; no sort of the whole tree. */
function topByCommit(rows: readonly ProcRow[]): ProcRow[] {
  const rank = (row: ProcRow): number => row.privateMemory ?? row.memory
  const top: ProcRow[] = []
  for (const row of rows) {
    let at = top.length
    while (at > 0 && rank(top[at - 1]) < rank(row)) {
      at -= 1
    }
    if (at < TOP_PROCESS_COUNT) {
      top.splice(at, 0, row)
      top.length = Math.min(top.length, TOP_PROCESS_COUNT)
    }
  }
  return top
}

type PtyTopProcess = {
  row: ProcRow
  owner?: { pty: PtyRegistration; ancestors: ProcRow[] }
  survivedExit?: true
}

export type PtyTreeMemorySample = {
  details: CrashReportDetails
  sampledAtMs: number
  top: PtyTopProcess[]
  candidates: PtyTopProcess[]
  windows: boolean
}

export function collectPtyProcesses(
  index: ProcIndex,
  ptys: readonly PtyRegistration[],
  previous: readonly PtyTopProcess[],
  sampledAtMs: number,
  windows: boolean
): { rows: ProcRow[]; top: PtyTopProcess[]; candidates: PtyTopProcess[] } {
  const verifiedRoots = new Set<PtyRegistration>()
  const trees = claimPtyProcessTrees(
    index,
    ptys.filter((pty) => {
      if (!windows) {
        return true
      }
      const root = pty.pid === null ? undefined : index.byPid.get(pty.pid)
      if (!root) {
        return false
      }
      const startedAtMs = windowsStartTimeMs(root)
      if (startedAtMs === undefined || pty.rootStartedAtMs === undefined) {
        return true
      }
      if (startedAtMs !== pty.rootStartedAtMs) {
        return false
      }
      if (pty.lifetime) {
        verifiedRoots.add(pty)
      }
      return true
    })
  )
  const rows = trees.flatMap((tree) => tree.rows)
  const retained = new Map<ProcRow, PtyTopProcess>()
  for (const entry of previous) {
    const pty = entry.owner?.pty
    const exit = pty?.lifetime?.exit
    const current = index.byPid.get(entry.row.pid)
    const root = pty?.pid == null ? undefined : index.byPid.get(pty.pid)
    if (
      !exit ||
      exit.atMs > sampledAtMs ||
      current?.pid === pty?.pid ||
      !current ||
      rows.includes(current) ||
      windowsStartTimeMs(current) === undefined ||
      current.startTicks !== entry.row.startTicks ||
      (root &&
        (windowsStartTimeMs(root) === undefined ||
          windowsStartTimeMs(root) === pty?.rootStartedAtMs))
    ) {
      continue
    }
    retained.set(current, { ...entry, row: current, survivedExit: true })
    rows.push(current)
  }

  const top = topByCommit(rows).map((row): PtyTopProcess => {
    const surviving = retained.get(row)
    if (surviving) {
      return surviving
    }
    if (!windows) {
      return { row }
    }
    const pty = trees.find((tree) => tree.rows.includes(row))!.pty
    if (!verifiedRoots.has(pty)) {
      return { row }
    }
    const ancestors: ProcRow[] = []
    let child = row
    while (child.pid !== pty.pid && ancestors.length < MAX_ANCESTORS) {
      const parent = index.byPid.get(child.ppid)
      if (
        !parent ||
        parent.startTicks === undefined ||
        child.startTicks === undefined ||
        parent.relativeStart ||
        child.relativeStart ||
        parent.startTicks > child.startTicks ||
        parent.pid === row.pid ||
        ancestors.includes(parent)
      ) {
        break
      }
      ancestors.push(parent)
      child = parent
    }
    return child.pid === pty.pid ? { row, owner: { pty, ancestors } } : { row }
  })
  const candidates = top.filter(({ owner }) => owner)
  for (const entry of previous) {
    if (candidates.length === TOP_PROCESS_COUNT) {
      break
    }
    const current = index.byPid.get(entry.row.pid)
    // A fallback cannot verify the prior identity. Keep it only for a future absolute match.
    if (current && windowsStartTimeMs(current) === undefined) {
      candidates.push(entry)
    }
  }
  return { rows, top, candidates }
}

const EXECUTABLE_CLASSES: ReadonlyMap<string, string> = new Map([
  ...['bash', 'cmd', 'fish', 'powershell', 'pwsh', 'sh', 'wsl', 'zsh'].map(
    (name) => [name, 'shell'] as const
  ),
  ...['cargo', 'cmake', 'esbuild', 'make', 'msbuild', 'tsc', 'webpack'].map(
    (name) => [name, 'build-tool'] as const
  ),
  ...['jest', 'playwright', 'pytest', 'vitest'].map((name) => [name, 'test-runner'] as const),
  ...['next', 'vite', 'webpack-dev-server'].map((name) => [name, 'dev-server'] as const),
  ['node', 'node-script']
])

function knownAgent(row: ProcRow): string | undefined {
  const agent = recognizeAgentProcess(row.name)?.agent
  return agent && !GENERIC_PROCESS_NAME_AGENTS.has(agent) ? agent : undefined
}

function ptyTopProcessDetails(top: readonly PtyTopProcess[], windows: boolean): CrashReportDetails {
  const details: CrashReportDetails = {}
  if (windows) {
    details[`${PTY_TREE_MEMORY_KEY_PREFIX}Identity`] = top.some(({ owner }) => owner)
      ? 'verified'
      : 'unknown'
  }
  top.forEach(({ row, owner, survivedExit }, i) => {
    const key = `${PTY_TREE_MEMORY_KEY_PREFIX}Top${i + 1}`
    details[`${key}MemoryMB`] = toMB(row.memory)
    if (row.privateMemory !== undefined) {
      details[`${key}CommitMB`] = toMB(row.privateMemory)
    }
    if (!windows) {
      details[`${key}Name`] = row.name ?? 'unknown'
      return
    }
    if (!owner) {
      details[`${key}Identity`] = 'unknown'
      return
    }
    const { pty, ancestors } = owner
    const name = executableBasename(row.name)?.toLowerCase() ?? ''
    const agent = knownAgent(row)
    const commandClass = agent ? 'agent-cli' : (EXECUTABLE_CLASSES.get(name) ?? 'unknown')
    const helper = name === 'conhost' || name === 'openconsole' ? 'console-host' : null
    details[`${key}Name`] = agent ?? (commandClass !== 'unknown' || helper ? name : 'unknown')
    details[`${key}Pid`] = row.pid
    details[`${key}ParentPid`] = row.ppid
    details[`${key}StartTicks`] = row.startTicks?.toString() ?? null
    details[`${key}AncestorPidsAtOwnership`] = ancestors.map((ancestor) => ancestor.pid).join(',')
    details[`${key}PtyRootPid`] = pty.pid
    // Session ids can contain workspace paths.
    details[`${key}PtySession`] = createHash('sha256')
      .update(pty.sessionId ?? pty.ptyId)
      .digest('hex')
      .slice(0, 24)
    details[`${key}CommandClass`] = commandClass
    details[`${key}Agent`] = agent ?? null
    details[`${key}AncestorAgent`] = ancestors.map(knownAgent).find(Boolean) ?? null
    details[`${key}Helper`] = helper
    details[`${key}PtyExitedAtMs`] = pty.lifetime?.exit?.atMs ?? null
    details[`${key}PtyExitKind`] = pty.lifetime?.exit?.kind ?? null
    details[`${key}SurvivedPtyExit`] = survivedExit ?? false
  })
  return details
}

export function formatPtyTreeMemorySample(
  entry: PtyTreeMemorySample | null,
  nowMs: number
): CrashReportDetails | null {
  if (!entry) {
    return null
  }
  return {
    [`${PTY_TREE_MEMORY_KEY_PREFIX}SampleAgeMs`]: Math.max(0, nowMs - entry.sampledAtMs),
    ...entry.details,
    ...ptyTopProcessDetails(entry.top, entry.windows)
  }
}

export function renamePtyTreeMemoryDetails(
  details: CrashReportDetails,
  prefix: string
): CrashReportDetails {
  return Object.fromEntries(
    Object.entries(details).map(([key, value]) => [
      key.startsWith(PTY_TREE_MEMORY_KEY_PREFIX)
        ? `${prefix}${key.slice(PTY_TREE_MEMORY_KEY_PREFIX.length)}`
        : key,
      value
    ])
  )
}

export function summarizePtyTreeMemory(
  index: ProcIndex,
  ptys: readonly PtyRegistration[],
  daemonPid: number | null,
  rows: readonly ProcRow[],
  windows: boolean
): CrashReportDetails {
  const details: CrashReportDetails = {
    [`${PTY_TREE_MEMORY_KEY_PREFIX}PtyCount`]: ptys.length,
    [`${PTY_TREE_MEMORY_KEY_PREFIX}ProcessCount`]: rows.length,
    [`${PTY_TREE_MEMORY_KEY_PREFIX}MemoryMetric`]: index.memoryMetric
  }
  addMemoryDetails(details, '', sumMemory(rows))
  // getAppMetrics omits the detached daemon. Its other descendants (console hosts, PTYs
  // the registry could not attribute) are reported apart so they never read as daemon memory.
  // The authenticated pid may be stale (restart, pid reuse): require it to parent a PTY root.
  // Windows keeps a dead parent's pid, so there it must also provably predate that root.
  const daemonStart = daemonPid === null ? undefined : index.byPid.get(daemonPid)?.startTicks
  const parentsPtyRoot =
    daemonPid !== null &&
    ptys.some((pty) => {
      const root = pty.pid == null ? undefined : index.byPid.get(pty.pid)
      if (root?.ppid !== daemonPid) {
        return false
      }
      if (!windows) {
        return true
      }
      return (
        daemonStart !== undefined && root.startTicks !== undefined && daemonStart <= root.startTicks
      )
    })
  if (daemonPid !== null && parentsPtyRoot) {
    const daemonRow = index.byPid.get(daemonPid)
    if (daemonRow) {
      addMemoryDetails(details, 'Daemon', sumMemory([daemonRow]))
      const claimed = new Set(rows.map((row) => row.pid))
      const others = collectSubtree(index, daemonPid, claimed, windows).flatMap((pid) =>
        pid === daemonPid ? [] : (index.byPid.get(pid) ?? [])
      )
      addMemoryDetails(details, 'Unattributed', sumMemory(others))
    }
  }
  return details
}
