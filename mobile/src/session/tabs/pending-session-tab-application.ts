import { releaseTerminalCreateLock } from '../../terminal/session/creation/terminal-create-lock'
import { setPendingOpenTarget } from '../../terminal/session/streaming/mobile-terminal-stream-subscribe'
import { activateMobileSessionTab } from './mobile-session-tab-activation'
import type { MobileSessionGroups } from '../mobile-session-groups'
import type { MobileSessionTab, SessionTabsResult } from './mobile-session-tabs'
import { pinsLaunchedTerminal, resolvePendingSelection } from './pending-session-selection'
import { confirmsMirroredTabSelection } from './session-tab-snapshot-gate'

/** Applies what a snapshot decides about a pending launch or a return to a chat. */
export function settlePendingSelection(
  {
    tabState,
    creation,
    connectionRefs,
    selection,
    nativeChat,
    subscriptions
  }: Pick<
    MobileSessionGroups,
    'tabState' | 'creation' | 'connectionRefs' | 'selection' | 'nativeChat' | 'subscriptions'
  >,
  result: SessionTabsResult,
  tabs: readonly MobileSessionTab[],
  source?: 'list' | 'stream'
): void {
  const { pendingSelectionRef } = selection
  const { selectedSessionTabIdRef } = tabState
  const { nativeChatController } = nativeChat
  const pending = pendingSelectionRef.current
  const fromHost = confirmsMirroredTabSelection(result.publicationEpoch)
  const launch = resolvePendingSelection(pending, tabs, fromHost, result, source)
  pendingSelectionRef.current = launch.selection
  selectedSessionTabIdRef.current = launch.restoredTabId ?? selectedSessionTabIdRef.current
  if (launch.landed && pending?.kind === 'launched') {
    // Release creation when its tab lands; prompt delivery can delay the reply by a minute.
    releaseTerminalCreateLock(creation, pending.lock)
    // Pin before arming the open target: choosing the terminal view clears it as an explicit open.
    if (pinsLaunchedTerminal(pending, launch.landed, nativeChatController)) {
      nativeChatController.setTabView(launch.landed.id, 'terminal')
    }
    setPendingOpenTarget(subscriptions, launch.landed.id)
  }
  if (launch.landed && connectionRefs.clientRef.current) {
    // Launches carry no navigation; persist the pick or this device stays on its old host tab.
    void activateMobileSessionTab(connectionRefs.clientRef.current, {
      worktree: `id:${result.worktree}`,
      tabId: launch.landed.id,
      notifyClients: false,
      navigation: 'caller',
      intent: 'user'
    }).catch(() => {})
  }
}
