import { listRegisteredPtys } from '../memory/pty-registry'
import {
  readWindowsProcessTable,
  readWindowsProcessTableFresh,
  type WindowsProcessRow
} from '../windows/windows-process-table'
import type { ProcessMetadata } from './local-workspace-port-scan-state'
import { findOwningTerminalPty, terminalsByRootPid } from './listener-terminal-pty'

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
    const terminalsByPid = terminalsByRootPid(listRegisteredPtys())
    const rowsByPid = new Map<number, WindowsProcessRow>(rows.map((row) => [row.pid, row]))
    for (const pid of pids) {
      const row = rowsByPid.get(pid)
      if (row) {
        const terminal = findOwningTerminalPty({
          startPid: pid,
          rowsByPid,
          terminalsByPid,
          requireStartTimes: true
        })
        const worktreeTerminal = terminal?.worktreeId
          ? terminal
          : findOwningTerminalPty({
              startPid: pid,
              rowsByPid,
              terminalsByPid,
              requireStartTimes: true,
              requireWorktreeId: true
            })
        result.set(pid, {
          processName: row.name,
          creationTimeMs: row.creationTimeMs,
          commandLine: row.command || undefined,
          ...(worktreeTerminal?.worktreeId
            ? { terminalWorktreeId: worktreeTerminal.worktreeId }
            : {}),
          ...(terminal ? { terminalPtyId: terminal.ptyId } : {})
        })
      }
    }
  } catch {
    // Process metadata is optional; port rows still render without attribution.
  }
  return result
}
