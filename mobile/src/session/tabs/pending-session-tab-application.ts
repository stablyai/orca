import { releaseTerminalCreateLock } from '../../terminal/session/creation/terminal-create-lock'
import { setPendingOpenTarget } from '../../terminal/session/streaming/mobile-terminal-stream-subscribe'
import { activateMobileSessionTab } from './mobile-session-tab-activation'
import type { MobileSessionTabApplicationScope } from './mobile-session-tab-application-scope'
import type { MobileSessionTab, SessionTabsResult } from './mobile-session-tabs'
import { pinsLaunchedTerminal, resolveLaunchedSelection } from './pending-session-selection'

/** Turns a pending launch into a tab selection once a snapshot lists its tab. */
export function applyLandedLaunch(
  scope: MobileSessionTabApplicationScope,
  result: SessionTabsResult,
  tabs: readonly MobileSessionTab[]
): void {
  const pending = scope.pendingSelectionRef.current
  const launch = resolveLaunchedSelection(pending, tabs)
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
}
