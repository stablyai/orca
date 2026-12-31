import type { RuntimeTerminalResolvePane } from '#shared/terminal/runtime/runtime-terminal-contracts'
import { workspaceSessionListsTerminalTab } from '#shared/workspace-session/workspace-session-terminal-tab-close'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import type { TerminalQueriesDeps } from './terminal-queries-contract'

/** Names a pane's terminal: a window's menu knows only the pane key, agents and the CLI only the handle. */
export function resolveTerminalPane(
  { records, sessions, launches }: Pick<TerminalQueriesDeps, 'records' | 'sessions' | 'launches'>,
  paneKey: string,
  expectedWorktreeId?: string
): RuntimeTerminalResolvePane {
  const handle = records.getTerminalHandleForPaneKey(paneKey)
  if (!handle) {
    throw new Error('terminal_not_found')
  }
  const record = records.handles.get(handle)
  const pane = parsePaneKey(paneKey)
  const leaf = pane ? records.leaves.get(records.getLeafKey(pane.tabId, pane.leafId)) : null
  const pty = records.getPtyRecordForPaneKey(paneKey)
  const worktreeIds = [leaf?.worktreeId, pty?.worktreeId].filter((id): id is string => Boolean(id))
  // Why: pane coordinates restored by a paired client must not cross workspace ownership.
  if (new Set(worktreeIds).size > 1 || !answersFor(worktreeIds, expectedWorktreeId)) {
    throw new Error('terminal_not_found')
  }
  const worktreeId = worktreeIds[0] ?? null
  if (pane && !leaf && pty && !pty.connected && worktreeId) {
    // An exited PTY outlives its tab; once the host closed that tab the pane is gone, and a client
    // must not read the leftover record as a pane the host still owns (#9194).
    const session = sessions.getWorkspaceSessionForWorktree(worktreeId)
    if (
      session?.tabsByWorktree[worktreeId] &&
      !workspaceSessionListsTerminalTab(session, worktreeId, pane.tabId)
    ) {
      throw new Error('terminal_not_found')
    }
  }
  return {
    handle,
    tabId: pane?.tabId ?? record?.tabId ?? '',
    leafId: pane?.leafId ?? record?.leafId ?? '',
    ptyId: record?.ptyId ?? null,
    connected: pty?.connected === true,
    ...(worktreeId ? { worktreeId: physicalWorkspaceOf(worktreeId) } : {}),
    ...launches().getPtyExecutionHostMetadata(record?.ptyId ?? pty?.ptyId ?? null)
  }
}

/** A caller names the pane's own workspace or the one it runs in; a teammate's own is filed under their key. */
function answersFor(worktreeIds: readonly string[], expected: string | undefined): boolean {
  return (
    !expected ||
    (worktreeIds.length > 0 &&
      worktreeIds.every((id) => id === expected || physicalWorkspaceOf(id) === expected))
  )
}
