import { ownWorkspaceValues } from '../ownership/own-workspace-entries'
import type { WorkspaceSessionSnapshot } from './workspace-session'

type BrowserTabSnapshotFields = Pick<
  WorkspaceSessionSnapshot,
  | 'activeBrowserTabIdByWorktree'
  | 'browserPagesByWorkspace'
  | 'browserTabsByWorktree'
  | 'remoteBrowserPageHandlesByPageId'
  | 'unifiedTabsByWorktree'
>

// The live array stays when nothing was dropped, so saves see that workspace as unchanged.
function keepWhenUnfiltered<T>(source: T[], filtered: T[]): T[] {
  return filtered.length === source.length ? source : filtered
}

/** Drop the browser tabs a restore can't own: unpublished optimistic ones, whose pages have no host yet, and
 *  another desktop's, which that desktop's next frame lists again (#77165). */
export function withoutUnsavedBrowserTabs<T extends BrowserTabSnapshotFields>(
  snapshot: T,
  options?: { keepsPairedDesktopTabs?: boolean }
): T {
  const handles = snapshot.remoteBrowserPageHandlesByPageId ?? {}
  const unsavedWorkspaceIds = new Set<string>()
  for (const [workspaceId, pages] of Object.entries(snapshot.browserPagesByWorkspace)) {
    if (pages.some((page) => handles[page.id]?.staged === true)) {
      unsavedWorkspaceIds.add(workspaceId)
    }
  }
  if (!options?.keepsPairedDesktopTabs) {
    for (const tabs of ownWorkspaceValues(snapshot.browserTabsByWorktree)) {
      for (const tab of tabs) {
        if (tab.isPairedDesktopPage) {
          unsavedWorkspaceIds.add(tab.id)
        }
      }
    }
  }
  if (unsavedWorkspaceIds.size === 0) {
    return snapshot
  }

  const browserPagesByWorkspace = { ...snapshot.browserPagesByWorkspace }
  for (const workspaceId of unsavedWorkspaceIds) {
    delete browserPagesByWorkspace[workspaceId]
  }

  return {
    ...snapshot,
    browserTabsByWorktree: Object.fromEntries(
      Object.entries(snapshot.browserTabsByWorktree).map(([worktreeId, workspaces]) => [
        worktreeId,
        keepWhenUnfiltered(
          workspaces,
          workspaces.filter((workspace) => !unsavedWorkspaceIds.has(workspace.id))
        )
      ])
    ),
    browserPagesByWorkspace,
    activeBrowserTabIdByWorktree: Object.fromEntries(
      Object.entries(snapshot.activeBrowserTabIdByWorktree).map(([worktreeId, workspaceId]) => [
        worktreeId,
        workspaceId && unsavedWorkspaceIds.has(workspaceId) ? null : workspaceId
      ])
    ),
    // Drop unified tabs too so persisted group order/focus cannot retain their slots.
    unifiedTabsByWorktree: Object.fromEntries(
      Object.entries(snapshot.unifiedTabsByWorktree).map(([worktreeId, tabs]) => [
        worktreeId,
        keepWhenUnfiltered(
          tabs,
          tabs.filter(
            (tab) => !(tab.contentType === 'browser' && unsavedWorkspaceIds.has(tab.entityId))
          )
        )
      ])
    )
  }
}
