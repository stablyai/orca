import { isFrameDrawnServerWorkspace } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { useAppStore } from '@/store/index'
import { destroyWorkspaceWebviews } from '@/store/slices/browser/cleanup/browser-webview-cleanup'
import { runtimeEnvironmentIdForWorkspaceOwner } from '../../workspace/ownership/resolve-owner'
import { warnAmbiguousOwnerOnce } from '../../workspace/ownership/ambiguous-owner-warning'
import { closeBrowserWorkspaceTabOnHosts } from '@/runtime/browser/closing/browser-workspace-tab-close'
import type { BrowserWorkspaceTabClosePlan } from '@/runtime/browser/closing/browser-workspace-tab-close-plan'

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
  const environmentId = owner.kind === 'resolved' ? owner.environmentId : null
  const inheritsOwner =
    pageless ||
    (environmentId &&
      isFrameDrawnServerWorkspace(environmentId, worktreeId) &&
      !state.browserTabsByWorktree[worktreeId]?.some(
        (tab) => tab.id === workspaceId && tab.clientHost?.desktopOnly
      ))
  const plan = closeBrowserWorkspaceTabOnHosts({
    state,
    worktreeId,
    workspaceId,
    visibleTabId: tabId ?? workspaceId,
    focusedEnvironmentId: inheritsOwner ? environmentId : null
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
