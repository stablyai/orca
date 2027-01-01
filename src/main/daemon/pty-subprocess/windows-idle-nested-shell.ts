import {
  buildProcessTableIndex,
  getProcessTableIndex
} from '#shared/process-observation/tables/process-table-index'
import { isWslShellName } from '#shared/shell/launch/local-windows-terminal-runtime'
import type { WindowsProcessRow } from '../../windows/windows-process-table'
import { isInteractiveShellCommand } from './interactive-shell-command'

function startedBefore(
  childStartMs: number | undefined,
  parentStartMs: number | undefined
): boolean {
  return childStartMs !== undefined && parentStartMs !== undefined && childStartMs < parentStartMs
}

/**
 * Keep-awake only: true when a Windows PTY job holds only an unbranched chain of interactive shells with readable command lines.
 * Limitation: `WindowsProcessRow` does not expose POSIX-like process state (`S`/`R`) or CPU time, so pure in-shell built-in loops
 * without child processes cannot be distinguished from an idle prompt on Windows (the same boundary applies to a single Windows shell).
 */
export async function isWindowsIdleInteractiveNestedShellChain(
  shellPid: number,
  spawnedShellPath: string,
  jobProcessIds: ReadonlySet<number> | null | undefined,
  readCommandLineTable: () => Promise<readonly WindowsProcessRow[]>
): Promise<boolean> {
  if (!jobProcessIds?.has(shellPid) || jobProcessIds.size < 2 || isWslShellName(spawnedShellPath)) {
    return false
  }
  const tableRows = await readCommandLineTable()
  const fullIndex = getProcessTableIndex(tableRows)
  const shellRow = fullIndex.byPid.get(shellPid)
  if (!shellRow || !shellRow.name || isWslShellName(shellRow.name)) {
    return false
  }
  const members: WindowsProcessRow[] = []
  for (const pid of jobProcessIds) {
    const row = fullIndex.byPid.get(pid)
    if (!row || !row.name) {
      return false
    }
    members.push(row)
  }
  const memberIndex = buildProcessTableIndex(members)
  const visited = new Set<number>([shellPid])
  let current = shellRow
  while (visited.size < members.length) {
    const children = (memberIndex.childrenByPpid.get(current.pid) ?? []).filter(
      (row) => !visited.has(row.pid)
    )
    if (children.length !== 1) {
      return false
    }
    const next = children[0]
    if (startedBefore(next.creationTimeMs, current.creationTimeMs)) {
      return false
    }
    // Require a readable kernel command line so scripted nested shells (e.g. `cmd /c`, `pwsh -File`) stay active.
    if (next.commandLineUnavailable === true || next.command.trim().length === 0) {
      return false
    }
    if (!isInteractiveShellCommand(next.command)) {
      return false
    }
    visited.add(next.pid)
    current = next
  }
  // Ensure no escaped descendant (such as an MSIX/Store shell child) exists outside the job.
  for (const pid of visited) {
    const parentRow = fullIndex.byPid.get(pid)
    const allChildren = fullIndex.childrenByPpid.get(pid) ?? []
    if (
      allChildren.some(
        (child) =>
          !visited.has(child.pid) && !startedBefore(child.creationTimeMs, parentRow?.creationTimeMs)
      )
    ) {
      return false
    }
  }
  return true
}
