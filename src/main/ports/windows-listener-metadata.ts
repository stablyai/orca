import { listRegisteredPtys, type RegisteredPty } from '../memory/pty-registry'
import {
  readWindowsProcessTable,
  readWindowsProcessTableFresh,
  type WindowsProcessRow
} from '../windows/windows-process-table'
import type { ProcessMetadata } from './local-workspace-port-scan-state'

export async function loadWindowsProcessMetadata(
  pids: Set<number>,
  requireFresh = false
): Promise<Map<number, ProcessMetadata>> {
  const result = new Map<number, ProcessMetadata>()
  if (pids.size === 0) {
    return result
  }
  try {
    // Native snapshots avoid ~700ms PowerShell startup, visible conhost windows and Group Policy failures.
    const readTable = requireFresh ? readWindowsProcessTableFresh : readWindowsProcessTable
    const rows = await readTable()
    const terminalsByPid = new Map(listRegisteredPtys().map((pty) => [pty.pid, pty]))
    const rowsByPid = new Map(rows.map((row) => [row.pid, row]))
    for (const pid of pids) {
      const row = rowsByPid.get(pid)
      if (row) {
        result.set(pid, {
          processName: row.name,
          creationTimeMs: row.creationTimeMs,
          commandLine: row.command || undefined,
          terminalWorktreeId: findTerminalWorktreeId(row, rowsByPid, terminalsByPid)
        })
      }
    }
  } catch {
    // Process metadata is optional; port rows still render without attribution.
  }
  return result
}

// Ends a cycle of recycled PIDs; nested script runners stay far below it.
const MAX_ANCESTOR_DEPTH = 64

/** Windows recycles PIDs, so every link needs start times that prove it; CIM rows have none. */
function findTerminalWorktreeId(
  listener: WindowsProcessRow,
  rowsByPid: ReadonlyMap<number, WindowsProcessRow>,
  terminalsByPid: ReadonlyMap<number | null, RegisteredPty>
): string | undefined {
  let row: WindowsProcessRow | undefined = listener
  let childCreatedAtMs = Infinity
  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH; depth++) {
    if (row?.creationTimeMs === undefined || row.creationTimeMs > childCreatedAtMs) {
      return undefined
    }
    const terminal = terminalsByPid.get(row.pid)
    if (terminal?.worktreeId && row.creationTimeMs <= terminal.registeredAtMs) {
      return terminal.worktreeId
    }
    childCreatedAtMs = row.creationTimeMs
    row = rowsByPid.get(row.ppid)
  }
  return undefined
}
