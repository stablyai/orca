import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'

type SessionStore = {
  getWorkspaceSession?: (hostId: string) => WorkspaceSessionState | null | undefined
  getWorkspaceSessionHostIds?: () => readonly string[]
}

/** Terminal tabs the workspace pins, read from every partition that lists it. A stop that targets
 *  the whole workspace must leave these running unless teardown is giving the workspace up. */
export function collectPinnedTerminalTabIds(
  store: SessionStore | null | undefined,
  worktreeId: string
): Set<string> {
  const pinned = new Set<string>()
  if (!store?.getWorkspaceSession) {
    return pinned
  }
  for (const hostId of store.getWorkspaceSessionHostIds?.() ?? []) {
    const session = store.getWorkspaceSession(hostId)
    if (!session) {
      continue
    }
    for (const tab of session.tabsByWorktree[worktreeId] ?? []) {
      if (tab.isPinned) {
        pinned.add(tab.id)
      }
    }
    for (const tab of session.unifiedTabs?.[worktreeId] ?? []) {
      if (tab.isPinned) {
        pinned.add(tab.id)
      }
    }
  }
  return pinned
}
