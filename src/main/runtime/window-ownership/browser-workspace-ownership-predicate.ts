import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'

/**
 * Resolve ownership of `browserPagesByWorkspace` keys (`BrowserWorkspace.id`, not `worktreeId`).
 * Stored ownership wins so a sender cannot hijack an existing foreign browser workspace; new entries
 * absent from `stored` must attribute every page to a workspace owned by the sender.
 */
export function createBrowserWorkspaceOwnershipPredicate(
  stored: WorkspaceSessionState,
  ownsWorkspace: (key: string) => boolean,
  incoming?: Pick<WorkspaceSessionPatch, 'browserTabsByWorktree' | 'browserPagesByWorkspace'>,
  incomingEntriesSet?: Readonly<Record<string, unknown>>
): (browserWorkspaceId: string) => boolean {
  const worktreeByBrowserWorkspaceId = new Map<string, string>()
  for (const [worktreeId, tabs] of Object.entries(stored.browserTabsByWorktree ?? {})) {
    for (const tab of tabs ?? []) {
      if (typeof tab?.id === 'string') {
        worktreeByBrowserWorkspaceId.set(tab.id, worktreeId)
      }
    }
  }
  for (const [browserWorkspaceId, pages] of Object.entries(stored.browserPagesByWorkspace ?? {})) {
    if (worktreeByBrowserWorkspaceId.has(browserWorkspaceId)) {
      continue
    }
    const worktreeId = pages?.find((page) => typeof page?.worktreeId === 'string')?.worktreeId
    if (worktreeId) {
      worktreeByBrowserWorkspaceId.set(browserWorkspaceId, worktreeId)
    }
  }
  const incomingWorktreeByBrowserWorkspaceId = new Map<string, string>()
  for (const [worktreeId, tabs] of Object.entries(incoming?.browserTabsByWorktree ?? {})) {
    for (const tab of tabs ?? []) {
      if (typeof tab?.id === 'string' && !worktreeByBrowserWorkspaceId.has(tab.id)) {
        incomingWorktreeByBrowserWorkspaceId.set(tab.id, worktreeId)
      }
    }
  }
  const pagesAllOwned = (rawPages: unknown): boolean => {
    if (!Array.isArray(rawPages) || rawPages.length === 0) {
      return false
    }
    return rawPages.every(
      (page) =>
        typeof page === 'object' &&
        page !== null &&
        'worktreeId' in page &&
        typeof page.worktreeId === 'string' &&
        ownsWorkspace(page.worktreeId)
    )
  }
  return (browserWorkspaceId: string): boolean => {
    const storedWorktreeId = worktreeByBrowserWorkspaceId.get(browserWorkspaceId)
    if (storedWorktreeId !== undefined) {
      return ownsWorkspace(storedWorktreeId)
    }
    const incomingWorktreeId = incomingWorktreeByBrowserWorkspaceId.get(browserWorkspaceId)
    if (incomingWorktreeId !== undefined) {
      return ownsWorkspace(incomingWorktreeId)
    }
    const incomingPages =
      incomingEntriesSet?.[browserWorkspaceId] ??
      incoming?.browserPagesByWorkspace?.[browserWorkspaceId]
    return pagesAllOwned(incomingPages)
  }
}
