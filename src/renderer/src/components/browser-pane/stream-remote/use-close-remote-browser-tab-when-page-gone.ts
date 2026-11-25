import { useEffect } from 'react'
import { useAppStore } from '@/store'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { getBrowserPageRuntimeEnvironmentId } from '../../../../../shared/browser/browser-page-runtime-owner'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import type { BrowserPage as BrowserPageState } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { RemoteBrowserStreamLifecycle } from './remote-browser-stream-lifecycle'

/** On unmount or a runtime change, closes the page's remote tab once the local page is gone or no
 *  longer runs on that runtime; a page still there keeps its remote tab. */
export function useCloseRemoteBrowserTabWhenPageGone({
  activeRuntimeEnvironmentId,
  browserTab,
  lifecycle,
  runtimeWorktree,
  worktreeId
}: {
  activeRuntimeEnvironmentId: string
  browserTab: Pick<BrowserPageState, 'id' | 'workspaceId'>
  lifecycle: RemoteBrowserStreamLifecycle
  runtimeWorktree: ReturnType<typeof toRuntimeWorktreeSelector>
  worktreeId: string
}): void {
  useEffect(() => {
    if (!activeRuntimeEnvironmentId) {
      return
    }
    return () => {
      const remotePageId = lifecycle.tokens.remotePage
      if (!remotePageId) {
        return
      }
      const state = useAppStore.getState()
      const page = state.browserPagesByWorkspace[browserTab.workspaceId]?.find(
        (candidate) => candidate.id === browserTab.id
      )
      // A page can run on another runtime than its workspace (a paired desktop's page in an SSH host's workspace).
      if (
        page &&
        getBrowserPageRuntimeEnvironmentId(
          page,
          runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId)
        ) === activeRuntimeEnvironmentId
      ) {
        return
      }
      const removedHandle = state.removeRemoteBrowserPageHandle(browserTab.id, remotePageId)
      lifecycle.tokens.setRemotePage(null)
      if (!removedHandle) {
        return
      }
      // Why: remote tabs outlive React components on the daemon; close only when the local page or its runtime environment is gone.
      void callRuntimeRpc(
        { kind: 'environment', environmentId: removedHandle.environmentId },
        'browser.tabClose',
        { worktree: runtimeWorktree, page: removedHandle.remotePageId },
        { timeoutMs: 15_000, suppressFeatureInteraction: true }
      ).catch(() => {})
    }
  }, [
    activeRuntimeEnvironmentId,
    browserTab.id,
    browserTab.workspaceId,
    lifecycle,
    runtimeWorktree,
    worktreeId
  ])
}
