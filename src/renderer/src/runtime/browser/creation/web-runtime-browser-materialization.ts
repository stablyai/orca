import type { AppState } from '@/store/types'
import { useAppStore } from '../../../store/index'

type BrowserMaterializationState = Pick<
  AppState,
  | 'browserPagesByWorkspace'
  | 'browserTabsByWorktree'
  | 'remoteBrowserPageHandlesByPageId'
  | 'unifiedTabsByWorktree'
>

export function hasMaterializedWebRuntimeBrowserPage(
  state: BrowserMaterializationState,
  environmentId: string,
  worktreeId: string,
  remotePageId: string,
  expectedGroupId?: string
): boolean {
  return (state.browserTabsByWorktree[worktreeId] ?? []).some((workspace) => {
    const hasRemotePage = (state.browserPagesByWorkspace[workspace.id] ?? []).some((page) => {
      const handle = state.remoteBrowserPageHandlesByPageId[page.id]
      // Staged handles are optimistic guesses, not proof the host published the page.
      return (
        handle?.environmentId === environmentId &&
        handle.remotePageId === remotePageId &&
        handle.staged !== true
      )
    })
    if (!hasRemotePage) {
      return false
    }
    return (state.unifiedTabsByWorktree[worktreeId] ?? []).some(
      (tab) =>
        tab.contentType === 'browser' &&
        tab.entityId === workspace.id &&
        (!expectedGroupId || tab.groupId === expectedGroupId)
    )
  })
}

/** Local proof that this desktop asked for the page here; snapshot rebuilds keep it, a server never sets it. */
export function markDesktopPlacedClientPage(environmentId: string, remotePageId: string): void {
  const state = useAppStore.getState()
  for (const [pageId, handle] of Object.entries(state.remoteBrowserPageHandlesByPageId)) {
    if (handle.environmentId === environmentId && handle.remotePageId === remotePageId) {
      // Only on the server's own word that it landed here.
      if (!handle.placedHere && handle.placement?.kind === 'client') {
        state.setRemoteBrowserPageHandle(pageId, { ...handle, placedHere: true })
      }
      return
    }
  }
}
