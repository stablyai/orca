import type { AppState } from '@/store/types'
import type { CreateWebRuntimeSessionBrowserTabArgs } from './web-runtime-browser-creation-context'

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

export function finishMaterialized(
  args: CreateWebRuntimeSessionBrowserTabArgs,
  pageId?: string
): true {
  if (pageId) {
    args.onMaterialized?.(pageId)
  }
  return true
}

/** Local proof that this desktop asked for the page here; snapshot rebuilds keep it. */
export function markDesktopPlacedClientPage(
  state: Pick<AppState, 'remoteBrowserPageHandlesByPageId' | 'setRemoteBrowserPageHandle'>,
  environmentId: string,
  remotePageId: string
): void {
  for (const [pageId, handle] of Object.entries(state.remoteBrowserPageHandlesByPageId)) {
    if (handle.environmentId === environmentId && handle.remotePageId === remotePageId) {
      if (!handle.placedHere && handle.placement?.kind === 'client') {
        state.setRemoteBrowserPageHandle(pageId, { ...handle, placedHere: true })
      }
      return
    }
  }
}
