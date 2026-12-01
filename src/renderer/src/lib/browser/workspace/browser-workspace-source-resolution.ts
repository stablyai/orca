import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AppState } from '../../../store/types'

export type BrowserWorkspaceOwner = {
  worktreeId: string
  workspaceId: string
}

function findWorkspaceIdInWorktree(
  state: Pick<AppState, 'browserPagesByWorkspace'>,
  workspaces: readonly { id: string }[] | undefined,
  sourceId: string
): string | null {
  if (!workspaces) {
    return null
  }
  for (const workspace of workspaces) {
    if (
      workspace.id === sourceId ||
      (state.browserPagesByWorkspace[workspace.id] ?? []).some((page) => page.id === sourceId)
    ) {
      return workspace.id
    }
  }
  return null
}

export function isBrowserWorkspaceOwnerCurrent(
  state: Pick<AppState, 'browserTabsByWorktree' | 'browserPagesByWorkspace'>,
  owner: BrowserWorkspaceOwner,
  sourceId: string
): boolean {
  const workspaces = state.browserTabsByWorktree[owner.worktreeId]
  if (!workspaces?.some((workspace) => workspace.id === owner.workspaceId)) {
    return false
  }
  return (
    owner.workspaceId === sourceId ||
    (state.browserPagesByWorkspace[owner.workspaceId] ?? []).some((page) => page.id === sourceId)
  )
}

export function resolveBrowserWorkspaceOwner(
  state: Pick<AppState, 'browserTabsByWorktree' | 'browserPagesByWorkspace'>,
  sourceId: string,
  requiredWorktreeId?: string
): BrowserWorkspaceOwner | null {
  if (requiredWorktreeId) {
    const workspaceId = findWorkspaceIdInWorktree(
      state,
      state.browserTabsByWorktree[requiredWorktreeId],
      sourceId
    )
    return workspaceId ? { worktreeId: requiredWorktreeId, workspaceId } : null
  }
  for (const worktreeId in state.browserTabsByWorktree) {
    const workspaceId = findWorkspaceIdInWorktree(
      state,
      state.browserTabsByWorktree[worktreeId],
      sourceId
    )
    if (workspaceId) {
      return { worktreeId, workspaceId }
    }
  }
  return null
}

/** Re-resolves ownership only when the cached worktree/workspace slice changed and dropped `sourceId`. */
export function refreshBrowserWorkspaceOwner(
  state: Pick<AppState, 'browserTabsByWorktree' | 'browserPagesByWorkspace'>,
  prev: Pick<AppState, 'browserTabsByWorktree' | 'browserPagesByWorkspace'>,
  currentOwner: BrowserWorkspaceOwner | null,
  sourceId: string
): BrowserWorkspaceOwner | null {
  const tabsChanged = state.browserTabsByWorktree !== prev.browserTabsByWorktree
  const pagesChanged = state.browserPagesByWorkspace !== prev.browserPagesByWorkspace
  if (!tabsChanged && !pagesChanged) {
    return currentOwner
  }
  if (currentOwner) {
    const worktreeTabsChanged =
      tabsChanged &&
      state.browserTabsByWorktree[currentOwner.worktreeId] !==
        prev.browserTabsByWorktree[currentOwner.worktreeId]
    const workspacePagesChanged =
      pagesChanged &&
      state.browserPagesByWorkspace[currentOwner.workspaceId] !==
        prev.browserPagesByWorkspace[currentOwner.workspaceId]
    if (
      (!worktreeTabsChanged && !workspacePagesChanged) ||
      isBrowserWorkspaceOwnerCurrent(state, currentOwner, sourceId)
    ) {
      return currentOwner
    }
    return resolveBrowserWorkspaceOwner(state, sourceId)
  }
  if (tabsChanged) {
    for (const worktreeId in state.browserTabsByWorktree) {
      if (state.browserTabsByWorktree[worktreeId] === prev.browserTabsByWorktree[worktreeId]) {
        continue
      }
      const owner = resolveBrowserWorkspaceOwner(state, sourceId, worktreeId)
      if (owner) {
        return owner
      }
    }
  }
  if (pagesChanged) {
    for (const workspaceId in state.browserPagesByWorkspace) {
      if (
        state.browserPagesByWorkspace[workspaceId] === prev.browserPagesByWorkspace[workspaceId]
      ) {
        continue
      }
      if ((state.browserPagesByWorkspace[workspaceId] ?? []).some((page) => page.id === sourceId)) {
        return resolveBrowserWorkspaceOwner(state, workspaceId)
      }
    }
  }
  return null
}

/** Keep a source relationship only when exactly one live wrapper exists in the caller’s workspace. */
export function resolveBrowserSourceUnifiedTab(
  state: Pick<
    AppState,
    | 'browserTabsByWorktree'
    | 'browserPagesByWorkspace'
    | 'unifiedTabsByWorktree'
    | 'groupsByWorktree'
  >,
  sourcePageId: string,
  worktreeId: string
): Tab | undefined {
  const owningWorkspaceIds = (state.browserTabsByWorktree[worktreeId] ?? [])
    .filter((workspace) =>
      (state.browserPagesByWorkspace[workspace.id] ?? []).some((page) => page.id === sourcePageId)
    )
    .map((workspace) => workspace.id)
  if (owningWorkspaceIds.length !== 1) {
    return undefined
  }
  const wrappers = (state.unifiedTabsByWorktree[worktreeId] ?? []).filter(
    (tab) => tab.contentType === 'browser' && tab.entityId === owningWorkspaceIds[0]
  )
  if (wrappers.length !== 1) {
    return undefined
  }
  const wrapper = wrappers[0]
  const group = (state.groupsByWorktree[worktreeId] ?? []).find(
    (candidate) => candidate.id === wrapper.groupId
  )
  return group?.tabOrder.includes(wrapper.id) ? wrapper : undefined
}
