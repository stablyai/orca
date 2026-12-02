import type { CrashReportDetailValue } from '../../../shared/crash-reporting/crash-reporting'
import type { ProcessMemoryMetric } from '../../../shared/diagnostics/process-stats-types'
import { isFootprintSampleFresh } from '../../memory/darwin-process-footprint'
import {
  collectSubtree,
  hasProcessFootprintCoverage,
  requireProcessRowMemory,
  type ProcIndex,
  type ProcRow
} from '../../memory/process-index'
import type { PtyRegistration } from '../../memory/pty-registry'

export type CrashReportDetails = Record<string, CrashReportDetailValue>

export const PTY_TREE_MEMORY_KEY_PREFIX = 'ptyTreeMemoryPreGone'
const TOP_PROCESS_COUNT = 3
const BYTES_PER_MB = 1024 * 1024

const toMB = (bytes: number): number => Math.round(Math.max(0, bytes) / BYTES_PER_MB)

export type ReadMemory = (row: ProcRow) => number

function sumMemory(
  rows: readonly ProcRow[],
  memoryOf: ReadMemory
): { memory: number; commit: number | null } {
  let memory = 0
  // An empty set read no commit counter; 0 would look measured on hosts that never collect it.
  let commit: number | null = rows.length > 0 ? 0 : null
  for (const row of rows) {
    memory += memoryOf(row)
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
export function topByCommit(rows: readonly ProcRow[], memoryOf: ReadMemory): ProcRow[] {
  const rank = (row: ProcRow): number => row.privateMemory ?? memoryOf(row)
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

function findAttributedDaemon(
  index: ProcIndex,
  ptys: readonly PtyRegistration[],
  daemonPid: number | null
): ProcRow | undefined {
  if (daemonPid === null) {
    return undefined
  }
  // The authenticated pid may be stale (restart, pid reuse): require it to parent a PTY root.
  // Windows keeps a dead parent's pid, so there it must also provably predate that root.
  const daemon = index.byPid.get(daemonPid)
  const daemonStart = daemon?.startTicks
  const parentsPtyRoot = ptys.some(({ pid }) => {
    const root = pid == null ? undefined : index.byPid.get(pid)
    if (root?.ppid !== daemonPid) {
      return false
    }
    return (
      process.platform !== 'win32' ||
      (daemonStart !== undefined && root.startTicks !== undefined && daemonStart <= root.startTicks)
    )
  })
  return parentsPtyRoot ? daemon : undefined
}

export function measurePtyTreeMemory(
  index: ProcIndex,
  ptys: readonly PtyRegistration[],
  daemonPid: number | null,
  rows: readonly ProcRow[]
): {
  daemon: ProcRow | undefined
  others: ProcRow[]
  memoryOf: ReadMemory
  memoryMetric: ProcessMemoryMetric
} {
  const daemon = findAttributedDaemon(index, ptys, daemonPid)
  // Report the daemon's other descendants apart from both tracked terminals and the daemon itself.
  const others = daemon
    ? collectSubtree(index, daemon.pid, new Set(rows.map(({ pid }) => pid))).flatMap((pid) =>
        pid === daemon.pid ? [] : (index.byPid.get(pid) ?? [])
      )
    : []
  const sample = index.footprintSample
  const footprints =
    sample &&
    isFootprintSampleFresh(sample) &&
    hasProcessFootprintCoverage(rows, sample.footprints) &&
    (!daemon || sample.footprints.has(daemon.pid)) &&
    hasProcessFootprintCoverage(others, sample.footprints)
      ? sample.footprints
      : undefined
  return {
    daemon,
    others,
    memoryOf: (row) => requireProcessRowMemory(row, footprints),
    memoryMetric: footprints ? 'footprint' : index.residentMemoryMetric
  }
}

export function summarizePtyTreeMemory(measured: {
  ptyCount: number
  rows: readonly ProcRow[]
  top: readonly ProcRow[]
  daemon: ProcRow | undefined
  others: readonly ProcRow[]
  memoryOf: ReadMemory
  memoryMetric: ProcessMemoryMetric
}): CrashReportDetails {
  const { rows, top, daemon, memoryOf } = measured
  const details: CrashReportDetails = {
    [`${PTY_TREE_MEMORY_KEY_PREFIX}PtyCount`]: measured.ptyCount,
    [`${PTY_TREE_MEMORY_KEY_PREFIX}ProcessCount`]: rows.length,
    [`${PTY_TREE_MEMORY_KEY_PREFIX}MemoryMetric`]: measured.memoryMetric
  }
  addMemoryDetails(details, '', sumMemory(rows, memoryOf))
  if (daemon) {
    addMemoryDetails(details, 'Daemon', sumMemory([daemon], memoryOf))
    addMemoryDetails(details, 'Unattributed', sumMemory(measured.others, memoryOf))
  }
  top.forEach((row, i) => {
    const key = `${PTY_TREE_MEMORY_KEY_PREFIX}Top${i + 1}`
    details[`${key}Name`] = row.name ?? 'unknown'
    details[`${key}MemoryMB`] = toMB(memoryOf(row))
    if (row.privateMemory !== undefined) {
      details[`${key}CommitMB`] = toMB(row.privateMemory)
    }
  })
  return details
}
