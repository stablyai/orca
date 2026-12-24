import { releaseTerminalCreateLock } from '../../terminal/session/creation/terminal-create-lock'
import { setPendingOpenTarget } from '../../terminal/session/streaming/mobile-terminal-stream-subscribe'
import { activateMobileSessionTab } from './mobile-session-tab-activation'
import type { MobileSessionTab, SessionTabsResult } from './mobile-session-tabs'
import type { MobileSessionTabApplicationScope } from './mobile-session-tab-application-scope'
import {
  pendingSelectionHandle,
  pendingSelectionTabId,
  pinsLaunchedTerminal,
  resolveLaunchedSelection,
  retainUnpublishedPendingSelection
} from './pending-session-selection'

/** Resolve pending launch/create picks against incoming tabs; returns true when holding an unpublished create. */
export function applyPendingSessionSelection(
  scope: MobileSessionTabApplicationScope,
  result: SessionTabsResult,
  nextTabs: readonly MobileSessionTab[]
): boolean {
  const pending = scope.pendingSelectionRef.current
  const launch = resolveLaunchedSelection(pending, nextTabs)
  scope.pendingSelectionRef.current = launch.selection
  if (launch.landed && pending?.kind === 'launched') {
    // Release creation when its tab lands; prompt delivery can delay the reply by a minute.
    releaseTerminalCreateLock(scope, pending.lock)
    // Pin before arming the open target: choosing the terminal view clears it as an explicit open.
    if (pinsLaunchedTerminal(pending, launch.landed, scope.nativeChatController)) {
      scope.nativeChatController.setTabView(launch.landed.id, 'terminal')
    }
    setPendingOpenTarget(scope, launch.landed.id)
  }
  if (launch.landed && scope.clientRef.current) {
    // Launches carry no navigation; persist the pick or this device stays on its old host tab.
    void activateMobileSessionTab(scope.clientRef.current, {
      worktree: `id:${result.worktree}`,
      tabId: launch.landed.id,
      notifyClients: false,
      navigation: 'caller',
      intent: 'user'
    }).catch(() => {})
  }
  const retained = retainUnpublishedPendingSelection(scope.pendingSelectionRef.current, nextTabs)
  scope.pendingSelectionRef.current = retained.selection
  if (retained.expiredTabId && scope.selectedSessionTabIdRef.current === retained.expiredTabId) {
    scope.selectedSessionTabIdRef.current = null
  }
  if (!retained.holding) {
    return false
  }
  const heldTabId = pendingSelectionTabId(retained.selection)
  const heldHandle = pendingSelectionHandle(retained.selection)
  if (heldTabId) {
    scope.selectedSessionTabIdRef.current = heldTabId
    scope.activeSessionTabIdRef.current = heldTabId
    scope.setActiveSessionTabId(heldTabId)
  }
  scope.activeSessionTabTypeRef.current = 'terminal'
  if (heldHandle) {
    scope.activeHandleRef.current = heldHandle
    scope.setActiveHandle(heldHandle)
    scope.subscribeToTerminal(heldHandle)
  }
  scope.terminalDiagnosticsRef.current.tabsApplied(result, nextTabs, null, 'pending-created-hold')
  return true
}
