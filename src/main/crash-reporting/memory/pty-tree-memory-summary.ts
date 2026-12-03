import { createHash } from 'node:crypto'
import type { CrashReportDetailValue } from '../../../shared/crash-reporting/crash-reporting'
import { classifyProcessCommand } from '../../memory/process-command-role'
import { collectSubtree, type ProcIndex, type ProcRow } from '../../memory/process-index'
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

export type PtyTopProcess = {
  row: ProcRow
  pty: PtyRegistration
  rootStartTicks?: bigint
  ancestorPids: number[]
  ancestorAgent?: ReturnType<typeof classifyProcessCommand>['agent']
  survivedExit?: true
}

export function collectPtyProcesses(
  index: ProcIndex,
  ptys: readonly PtyRegistration[],
  previous: readonly PtyTopProcess[],
  sampledAtMs: number,
  windows: boolean
): { rows: ProcRow[]; top: PtyTopProcess[] } {
  const trees = claimPtyProcessTrees(
    index,
    ptys.filter((pty) => {
      if (!windows || pty.pid === null) {
        return true
      }
      const root = index.byPid.get(pty.pid)
      const known = previous.find(
        (entry) => entry.pty.lifecycle !== undefined && entry.pty.lifecycle === pty.lifecycle
      )
      return (
        root &&
        (known?.rootStartTicks === undefined ||
          root.relativeStart ||
          root.startTicks === known.rootStartTicks)
      )
    })
  )
  const rows = trees.flatMap((tree) => tree.rows)
  const retained = new Map<ProcRow, PtyTopProcess>()
  for (const entry of previous) {
    const exit = entry.pty.lifecycle?.exitedAtMs
    const current = index.byPid.get(entry.row.pid)
    const root = entry.pty.pid == null ? undefined : index.byPid.get(entry.pty.pid)
    if (
      exit === undefined ||
      exit > sampledAtMs ||
      !current ||
      rows.includes(current) ||
      absoluteStart(current) === undefined ||
      absoluteStart(current) !== absoluteStart(entry.row) ||
      (root && (absoluteStart(root) === undefined || absoluteStart(root) === entry.rootStartTicks))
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
    const pty = trees.find((tree) => tree.rows.includes(row))!.pty
    const ancestorPids: number[] = []
    let ancestorAgent: PtyTopProcess['ancestorAgent']
    let child = row
    while (windows && child.pid !== pty.pid && ancestorPids.length < MAX_ANCESTORS) {
      const parent = index.byPid.get(child.ppid)
      if (!parent || parent.pid === row.pid || ancestorPids.includes(parent.pid)) {
        break
      }
      ancestorPids.push(parent.pid)
      ancestorAgent ??= commandRole(parent).agent
      child = parent
    }
    const root = pty.pid == null ? undefined : index.byPid.get(pty.pid)
    return { row, pty, rootStartTicks: root && absoluteStart(root), ancestorPids, ancestorAgent }
  })
  return { rows, top }
}

function absoluteStart(row: ProcRow): bigint | undefined {
  return row.relativeStart ? undefined : row.startTicks
}

function commandRole(row: ProcRow): ReturnType<typeof classifyProcessCommand> {
  return row.commandRole ?? classifyProcessCommand(row.name)
}

export function ptyTopProcessDetails(
  top: readonly PtyTopProcess[],
  windows: boolean
): CrashReportDetails {
  const details: CrashReportDetails = {}
  top.forEach(({ row, pty, ancestorPids, ancestorAgent, survivedExit }, i) => {
    const key = `${PTY_TREE_MEMORY_KEY_PREFIX}Top${i + 1}`
    details[`${key}MemoryMB`] = toMB(row.memory)
    if (row.privateMemory !== undefined) {
      details[`${key}CommitMB`] = toMB(row.privateMemory)
    }
    if (!windows) {
      details[`${key}Name`] = row.name ?? 'unknown'
      return
    }
    const role = commandRole(row)
    details[`${key}Name`] = role.name
    details[`${key}Pid`] = row.pid
    details[`${key}ParentPid`] = row.ppid
    details[`${key}StartTicks`] = absoluteStart(row)?.toString() ?? null
    details[`${key}AncestorPidsAtOwnership`] = ancestorPids.join(',')
    details[`${key}PtyRootPid`] = pty.pid
    // Session ids can contain workspace paths.
    details[`${key}PtySession`] = createHash('sha256')
      .update(pty.sessionId ?? pty.ptyId)
      .digest('hex')
      .slice(0, 24)
    details[`${key}CommandClass`] = role.commandClass
    details[`${key}Agent`] = role.agent ?? null
    details[`${key}AncestorAgent`] = ancestorAgent ?? null
    details[`${key}Helper`] = role.helper ?? null
    details[`${key}PtyShutdownRequestedAtMs`] = pty.lifecycle?.shutdownRequestedAtMs ?? null
    details[`${key}PtyExitedAtMs`] = pty.lifecycle?.exitedAtMs ?? null
    details[`${key}SurvivedPtyExit`] = survivedExit ?? false
  })
  return details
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
