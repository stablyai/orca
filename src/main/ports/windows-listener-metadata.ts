import { listRegisteredPtys } from '../memory/pty-registry'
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
    const ptyWorktreeByPid = new Map<number, string>()
    for (const pty of listRegisteredPtys()) {
      if (pty.pid != null && pty.worktreeId != null) {
        ptyWorktreeByPid.set(pty.pid, pty.worktreeId)
      }
    }
    const rowsByPid = ptyWorktreeByPid.size > 0 ? new Map<number, WindowsProcessRow>() : null
    const targetRows: WindowsProcessRow[] = []
    for (const row of rows) {
      rowsByPid?.set(row.pid, row)
      if (pids.has(row.pid)) {
        targetRows.push(row)
      }
    }
    for (const row of targetRows) {
      const terminalWorktreeId = rowsByPid
        ? resolveAncestorTerminalWorktreeId(row.pid, rowsByPid, ptyWorktreeByPid)
        : undefined
      result.set(row.pid, {
        processName: row.name,
        creationTimeMs: row.creationTimeMs,
        commandLine: row.command || undefined,
        ...(terminalWorktreeId ? { terminalWorktreeId } : {})
      })
    }
  } catch {
    // Process metadata is optional; port rows still render without attribution.
  }
  return result
}

function resolveAncestorTerminalWorktreeId(
  startPid: number,
  rowsByPid: ReadonlyMap<number, WindowsProcessRow>,
  ptyWorktreeByPid: ReadonlyMap<number, string>
): string | undefined {
  const visited = new Set<number>()
  let currentPid = startPid
  while (currentPid > 0 && !visited.has(currentPid)) {
    visited.add(currentPid)
    const direct = ptyWorktreeByPid.get(currentPid)
    if (direct) {
      return direct
    }
    const row = rowsByPid.get(currentPid)
    if (!row || row.ppid <= 0 || row.ppid === currentPid) {
      break
    }
    const parent = rowsByPid.get(row.ppid)
    // Windows recycles parent PIDs, so follow a link only when start times prove it; the CIM fallback has none.
    if (
      row.creationTimeMs === undefined ||
      parent?.creationTimeMs === undefined ||
      row.creationTimeMs < parent.creationTimeMs
    ) {
      break
    }
    currentPid = row.ppid
  }
  return undefined
}
