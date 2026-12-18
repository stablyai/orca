import { isFrameDrawnServerWorkspace } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { serverLayoutApplyRoute } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import { useAppStore } from '@/store/index'
import { findWorkspace } from '@/store/slices/browser/pages/browser-page-records'
import { destroyWorkspaceWebviews } from '@/store/slices/browser/cleanup/browser-webview-cleanup'
import { runtimeEnvironmentIdForWorkspaceOwner } from '../../workspace/ownership/resolve-owner'
import { warnAmbiguousOwnerOnce } from '../../workspace/ownership/ambiguous-owner-warning'
import { closeBrowserWorkspaceTabOnHosts } from '@/runtime/browser/closing/browser-workspace-tab-close'
import type { BrowserWorkspaceTabClosePlan } from '@/runtime/browser/closing/browser-workspace-tab-close-plan'
import { recordWebRuntimeBrowserCreateUserClose } from '@/runtime/browser/creation/web-runtime-browser-create-cancellation'

const REFUSED_CLOSE_PLAN: BrowserWorkspaceTabClosePlan = {
  hostEnvironmentIds: [],
  closesLocally: false,
  removesVisibleTab: false
}

export function closeWorkspaceBrowserTab(worktreeId: string, workspaceId: string, tabId?: string) {
  const state = useAppStore.getState()
  const { closeBrowserTab, closeUnifiedTab } = state
  const owner = runtimeEnvironmentIdForWorkspaceOwner(state, { workspaceId: worktreeId })
  const pageless = (state.browserPagesByWorkspace[workspaceId] ?? []).length === 0
  if (owner.kind === 'ambiguous' && pageless) {
    warnAmbiguousOwnerOnce(worktreeId, 'close a browser tab on its host')
    return REFUSED_CLOSE_PLAN
  }
  // The one user-close boundary for in-flight creates: strip X, keyboard, and
  // bulk closes all funnel here, before the plan tears down the rows. Any handle
  // counts -- adoption clears `staged` while navigation may still be pending.
  // Lifecycle cleanup, rehome, and sync closes never reach this function.
  for (const page of state.browserPagesByWorkspace[workspaceId] ?? []) {
    const handle = state.remoteBrowserPageHandlesByPageId[page.id]
    if (handle) {
      recordWebRuntimeBrowserCreateUserClose({
        environmentId: handle.environmentId,
        worktreeId,
        remotePageId: handle.remotePageId
      })
    }
  }
  const environmentId = owner.kind === 'resolved' ? owner.environmentId : null
  const workspace =
    environmentId && isFrameDrawnServerWorkspace(environmentId, worktreeId)
      ? findWorkspace(state.browserTabsByWorktree, workspaceId)
      : null
  const isDesktopOnly =
    (workspace?.worktreeId === worktreeId && workspace.clientHost?.desktopOnly === true) ||
    (environmentId !== null &&
      isFrameDrawnServerWorkspace(environmentId, worktreeId) &&
      (serverLayoutApplyRoute(environmentId, worktreeId)
        ?.serverLayout?.()
        ?.browserTabs.some(
          (entry) => entry.id === workspaceId && entry.clientHost?.desktopOnly === true
        ) ??
        false))
  const focusedEnvironmentId = isDesktopOnly
    ? null
    : pageless || workspace?.worktreeId === worktreeId
      ? environmentId
      : null
  const visibleTabId = tabId ?? workspaceId
  const isPinned =
    (state.unifiedTabsByWorktree[worktreeId] ?? []).find(
      (entry) =>
        entry.contentType === 'browser' &&
        (entry.id === visibleTabId || entry.entityId === workspaceId)
    )?.isPinned === true
  const plan = closeBrowserWorkspaceTabOnHosts({
    state,
    worktreeId,
    workspaceId,
    visibleTabId,
    focusedEnvironmentId,
    ...(isPinned ? { force: true } : {})
  })
  // Cleanup closes must preserve workspace selection at both teardown sites.
  const cleanupOptions =
    plan.localCloseReason === 'cleanup'
      ? { preserveWorktreeSelection: true, recordInteraction: false }
      : undefined
  if (plan.closesLocally) {
    // Announce the MRU page selection before guest teardown triggers focus fallback.
    closeBrowserTab(
      workspaceId,
      plan.localCloseReason ? { reason: plan.localCloseReason } : undefined
    )
    destroyWorkspaceWebviews(state.browserPagesByWorkspace, workspaceId)
  }
  if (plan.removesVisibleTab && tabId) {
    closeUnifiedTab(tabId, cleanupOptions)
  }
  return plan
}
