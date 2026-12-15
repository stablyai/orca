import type { CrashReportDetailValue } from '../../../shared/crash-reporting/crash-reporting'
import { collectSubtree, type ProcIndex, type ProcRow } from '../../memory/process-index'
import type { PtyRegistration } from '../../memory/pty-registry'

export type CrashReportDetails = Record<string, CrashReportDetailValue>

export const PTY_TREE_MEMORY_KEY_PREFIX = 'ptyTreeMemoryPreGone'
const TOP_PROCESS_COUNT = 3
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
export function topByCommit(rows: readonly ProcRow[]): ProcRow[] {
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
  top: readonly ProcRow[]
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
      if (process.platform !== 'win32') {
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
      const others = collectSubtree(index, daemonPid, claimed).flatMap((pid) =>
        pid === daemonPid ? [] : (index.byPid.get(pid) ?? [])
      )
      addMemoryDetails(details, 'Unattributed', sumMemory(others))
    }
  }
  top.forEach((row, i) => {
    const key = `${PTY_TREE_MEMORY_KEY_PREFIX}Top${i + 1}`
    details[`${key}Name`] = row.name ?? 'unknown'
    details[`${key}MemoryMB`] = toMB(row.memory)
    if (row.privateMemory !== undefined) {
      details[`${key}CommitMB`] = toMB(row.privateMemory)
    }
  })
  return details
}
