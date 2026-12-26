import type { CrashReportDetailValue } from '../../../shared/crash-reporting/crash-reporting'
import { collectSubtree, type ProcIndex, type ProcRow } from '../../memory/process-index'
import type { PtyRegistration } from '../../memory/pty-registry'

export type CrashReportDetails = Record<string, CrashReportDetailValue>

export const PTY_TREE_MEMORY_KEY_PREFIX = 'ptyTreeMemoryPreGone'
const TOP_PROCESS_COUNT = 3
const TOP_PROGRAM_COUNT = 5
const BYTES_PER_MB = 1024 * 1024

/** What a sweep attributes, captured before it so a tree ending mid-sweep keeps its evidence. */
export type TrackedProcessRoots = {
  ptys: readonly PtyRegistration[]
  agentPids: readonly number[]
}

/** The sweep's rows under each kind of root; no process is in both. */
export type TrackedProcessRows = { ptys: readonly ProcRow[]; agents: readonly ProcRow[] }

const toMB = (bytes: number): number => Math.round(Math.max(0, bytes) / BYTES_PER_MB)

type MemoryTotal = { memory: number; commit: number | null }

function sumMemory(index: ProcIndex, rows: readonly ProcRow[]): MemoryTotal {
  let memory = 0
  let commit: number | null = index.hasPrivateMemory ? 0 : null
  for (const row of rows) {
    memory += row.memory
    // One unreadable counter makes the total unknown, not smaller.
    commit = commit === null || row.privateMemory === undefined ? null : commit + row.privateMemory
  }
  return { memory, commit }
}

function addMemoryDetails(details: CrashReportDetails, label: string, total: MemoryTotal): void {
  details[`${PTY_TREE_MEMORY_KEY_PREFIX}${label}MemoryMB`] = toMB(total.memory)
  if (total.commit !== null) {
    details[`${PTY_TREE_MEMORY_KEY_PREFIX}${label}CommitMB`] = toMB(total.commit)
  }
}

const rank = (row: ProcRow): number => row.privateMemory ?? row.memory

/** One linear pass keeping the largest few; no sort of the whole tree. */
function topByCommit(rows: readonly ProcRow[]): ProcRow[] {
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

function addTopPrograms(
  details: CrashReportDetails,
  index: ProcIndex,
  rows: readonly ProcRow[]
): void {
  const programs = new Map<string, { rows: ProcRow[]; rank: number }>()
  for (const row of rows) {
    const name = row.name ?? 'unknown'
    const program = programs.get(name) ?? { rows: [], rank: 0 }
    program.rows.push(row)
    program.rank += rank(row)
    programs.set(name, program)
  }
  const top = [...programs].sort(([, a], [, b]) => b.rank - a.rank).slice(0, TOP_PROGRAM_COUNT)
  top.forEach(([name, program], i) => {
    const label = `Program${i + 1}`
    details[`${PTY_TREE_MEMORY_KEY_PREFIX}${label}Name`] = name
    details[`${PTY_TREE_MEMORY_KEY_PREFIX}${label}ProcessCount`] = program.rows.length
    addMemoryDetails(details, label, sumMemory(index, program.rows))
  })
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
  roots: TrackedProcessRoots,
  daemonPid: number | null,
  rows: TrackedProcessRows
): CrashReportDetails {
  const trackedRows = [...rows.ptys, ...rows.agents]
  const details: CrashReportDetails = {
    [`${PTY_TREE_MEMORY_KEY_PREFIX}PtyCount`]: roots.ptys.length,
    [`${PTY_TREE_MEMORY_KEY_PREFIX}ProcessCount`]: rows.ptys.length,
    [`${PTY_TREE_MEMORY_KEY_PREFIX}MemoryMetric`]: index.memoryMetric
  }
  addMemoryDetails(details, '', sumMemory(index, rows.ptys))
  details[`${PTY_TREE_MEMORY_KEY_PREFIX}AgentCount`] = roots.agentPids.length
  details[`${PTY_TREE_MEMORY_KEY_PREFIX}AgentProcessCount`] = rows.agents.length
  addMemoryDetails(details, 'Agent', sumMemory(index, rows.agents))
  // getAppMetrics omits the detached daemon. Its other descendants (console hosts, PTYs or
  // agents no registry attributes) are reported apart so they never read as daemon memory.
  // The authenticated pid may be stale (restart, pid reuse): require it to parent a tracked root.
  // Windows keeps a dead parent's pid, so there it must also provably predate that root.
  const daemonStart = daemonPid === null ? undefined : index.byPid.get(daemonPid)?.startTicks
  const parentsTrackedRoot =
    daemonPid !== null &&
    [...roots.ptys.map((pty) => pty.pid), ...roots.agentPids].some((pid) => {
      const root = pid === null ? undefined : index.byPid.get(pid)
      if (root?.ppid !== daemonPid) {
        return false
      }
      if (process.platform !== 'win32') {
        return true
      }
      return (
        daemonStart !== undefined && root.startTicks !== undefined && daemonStart <= root.startTicks
      )
    })
  if (daemonPid !== null && parentsTrackedRoot) {
    const daemonRow = index.byPid.get(daemonPid)
    if (daemonRow) {
      addMemoryDetails(details, 'Daemon', sumMemory(index, [daemonRow]))
      const claimed = new Set(trackedRows.map((row) => row.pid))
      const others = collectSubtree(index, daemonPid, claimed, true).flatMap((pid) =>
        pid === daemonPid ? [] : (index.byPid.get(pid) ?? [])
      )
      addMemoryDetails(details, 'Unattributed', sumMemory(index, others))
    }
  }
  topByCommit(rows.ptys).forEach((row, i) => {
    const key = `${PTY_TREE_MEMORY_KEY_PREFIX}Top${i + 1}`
    details[`${key}Name`] = row.name ?? 'unknown'
    details[`${key}MemoryMB`] = toMB(row.memory)
    if (row.privateMemory !== undefined) {
      details[`${key}CommitMB`] = toMB(row.privateMemory)
    }
  })
  addTopPrograms(details, index, trackedRows)
  return details
}
