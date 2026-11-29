// Reopen on a workspace a server's frames draw: that server's main keeps the closed-tab stack and makes the tab.

import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeSessionTabsReopenClosedResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { useAppStore } from '../../../store/index'
import { unwrapRuntimeRpcResult } from '../../rpc/calls/runtime-rpc-result'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import { serverLayoutApplyRoute } from '../../workspace-layout/server/server-layout-apply-routes'
import { waitForLayoutFrame } from '../../browser/creation/web-runtime-browser-frame-drawn-create'
import {
  captureRuntimeEnvironmentCall,
  captureWebSessionIntentOwner,
  isWebRuntimeSessionActive
} from '../identity/web-runtime-session-environment'
import { WEB_SESSION_TAB_RPC_TIMEOUT_MS } from './web-session-tab-rpc-timeout'

/** 'unsupported': no server frames draw the workspace, or its server predates the method; the window's stack applies. */
export type ServerClosedTabReopen = 'reopened' | 'none' | 'unsupported'

export async function reopenServerClosedTab(
  environmentId: string,
  worktreeId: string
): Promise<ServerClosedTabReopen> {
  if (
    !serverLayoutApplyRoute(environmentId, worktreeId) ||
    !isWebRuntimeSessionActive(environmentId)
  ) {
    return 'unsupported'
  }
  const call = captureRuntimeEnvironmentCall(
    environmentId,
    captureWebSessionIntentOwner(environmentId).pairingRevision
  )
  let result: (RuntimeSessionTabsReopenClosedResult & { frameSeq?: number }) | undefined
  try {
    const response = await call({
      method: 'session.tabs.reopenClosed',
      params: { worktree: toRuntimeWorktreeSelector(worktreeId) },
      timeoutMs: WEB_SESSION_TAB_RPC_TIMEOUT_MS
    })
    result = unwrapRuntimeRpcResult(
      response as RuntimeRpcResponse<RuntimeSessionTabsReopenClosedResult & { frameSeq?: number }>
    )
  } catch (error) {
    if (hasRuntimeRpcErrorCode(error, 'method_not_found')) {
      return 'unsupported'
    }
    console.warn('[closed-tab-reopen] server reopen failed:', error)
    return 'none'
  }
  if (!result?.reopened) {
    return 'none'
  }
  await waitForLayoutFrame(result.frameSeq, environmentId)
  // Focus is this window's own: show the tab the server's frame just drew.
  const tabId = serverLayoutApplyRoute(environmentId, worktreeId)?.desktopTabId(result.tabId)
  const state = useAppStore.getState()
  if (tabId && state.unifiedTabsByWorktree[worktreeId]?.some((tab) => tab.id === tabId)) {
    state.activateTab(tabId, { worktreeId })
  }
  return 'reopened'
}
