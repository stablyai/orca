import type { BrowserPage } from '#shared/browser/workspaces/browser-workspace-types'
import { isLocalExecutionHost, type ExecutionHostId } from '#shared/execution-host/execution-host'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'

export type SavedBrowserSessionsSource = {
  getWorkspaceSessionHostIds(): readonly ExecutionHostId[]
  getWorkspaceSession(
    hostId?: string | null
  ): Pick<WorkspaceSessionState, 'browserTabsByWorktree' | 'browserPagesByWorkspace'>
}

export type RestoredLocalBrowserTabSessionHint = {
  sessionPartition?: string
  sessionProfileId?: string
}

function hasNonEmptyGroups<T>(groups: Record<string, readonly T[]> | undefined): boolean {
  if (!groups) {
    return false
  }
  for (const key in groups) {
    if (Object.hasOwn(groups, key) && (groups[key]?.length ?? 0) > 0) {
      return true
    }
  }
  return false
}

function sessionHasSavedBrowserTabs(
  session: Pick<WorkspaceSessionState, 'browserTabsByWorktree' | 'browserPagesByWorkspace'>
): boolean {
  return (
    hasNonEmptyGroups(session.browserTabsByWorktree) ||
    hasNonEmptyGroups(session.browserPagesByWorkspace)
  )
}

function isRestoredLocalProfilePage(page: BrowserPage): boolean {
  return (
    !page.docLocation &&
    !page.browserRuntimeEnvironmentId &&
    !page.remoteBrowserPageId &&
    !page.remoteBrowserPageClientHosted &&
    !page.remoteBrowserPagePlacedHere
  )
}

function collectLocalSessionHints(
  session: Pick<WorkspaceSessionState, 'browserTabsByWorktree' | 'browserPagesByWorkspace'>,
  seen: Set<string>,
  hints: RestoredLocalBrowserTabSessionHint[]
): boolean {
  let foundAnyTab = false
  const tabsByWorktree = session.browserTabsByWorktree
  if (!tabsByWorktree) {
    return false
  }
  for (const key in tabsByWorktree) {
    if (!Object.hasOwn(tabsByWorktree, key)) {
      continue
    }
    const tabs = tabsByWorktree[key]
    if (!tabs || tabs.length === 0) {
      continue
    }
    foundAnyTab = true
    for (const tab of tabs) {
      if (tab.clientHost) {
        continue
      }
      const pages = session.browserPagesByWorkspace?.[tab.id] ?? []
      const needsLocalBrowserSession =
        pages.length === 0
          ? !tab.docLocation
          : pages.some((page) => isRestoredLocalProfilePage(page))
      if (!needsLocalBrowserSession) {
        continue
      }
      const hintKey = `${tab.sessionPartition ?? ''}\0${tab.sessionProfileId ?? ''}`
      if (seen.has(hintKey)) {
        continue
      }
      seen.add(hintKey)
      hints.push({
        ...(tab.sessionPartition ? { sessionPartition: tab.sessionPartition } : {}),
        ...(tab.sessionProfileId ? { sessionProfileId: tab.sessionProfileId } : {})
      })
    }
  }
  return foundAnyTab
}

/** Checks local hosts first, stopping as soon as any saved browser tab or page is found. */
export function hasSavedBrowserTabs(source: SavedBrowserSessionsSource): boolean {
  const remoteHostIds: ExecutionHostId[] = []
  for (const hostId of source.getWorkspaceSessionHostIds()) {
    if (!isLocalExecutionHost(hostId)) {
      remoteHostIds.push(hostId)
      continue
    }
    if (sessionHasSavedBrowserTabs(source.getWorkspaceSession(hostId))) {
      return true
    }
  }
  for (const hostId of remoteHostIds) {
    if (sessionHasSavedBrowserTabs(source.getWorkspaceSession(hostId))) {
      return true
    }
  }
  return false
}

/** Collects deduplicated local browser profile hints needed to warm restored local tabs. */
export function collectRestoredLocalBrowserTabSessions(
  source: SavedBrowserSessionsSource
): RestoredLocalBrowserTabSessionHint[] {
  const seen = new Set<string>()
  const hints: RestoredLocalBrowserTabSessionHint[] = []
  for (const hostId of source.getWorkspaceSessionHostIds()) {
    if (!isLocalExecutionHost(hostId)) {
      continue
    }
    collectLocalSessionHints(source.getWorkspaceSession(hostId), seen, hints)
  }
  return hints
}

/** Summarizes saved browser tabs and local profile hints; reads remote hosts only if local has none. */
export function collectSavedBrowserStartupState(source: SavedBrowserSessionsSource): {
  hasSavedBrowserTabs: boolean
  restoredLocalTabSessions: RestoredLocalBrowserTabSessionHint[]
} {
  let hasTabs = false
  const seen = new Set<string>()
  const restoredLocalTabSessions: RestoredLocalBrowserTabSessionHint[] = []
  const remoteHostIds: ExecutionHostId[] = []

  for (const hostId of source.getWorkspaceSessionHostIds()) {
    if (!isLocalExecutionHost(hostId)) {
      remoteHostIds.push(hostId)
      continue
    }
    const session = source.getWorkspaceSession(hostId)
    if (collectLocalSessionHints(session, seen, restoredLocalTabSessions)) {
      hasTabs = true
    } else if (!hasTabs && hasNonEmptyGroups(session.browserPagesByWorkspace)) {
      hasTabs = true
    }
  }

  if (!hasTabs) {
    for (const hostId of remoteHostIds) {
      if (sessionHasSavedBrowserTabs(source.getWorkspaceSession(hostId))) {
        hasTabs = true
        break
      }
    }
  }

  return { hasSavedBrowserTabs: hasTabs, restoredLocalTabSessions }
}
