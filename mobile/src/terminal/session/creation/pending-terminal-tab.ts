import { tuiAgentDisplayName } from '../../../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import { dropPendingTab } from '../../../session/tabs/pending-new-tab'
import { withoutUnansweredLaunch } from '../../../session/tabs/pending-session-selection'
import { unlistedCreatedTab } from '../../../session/tabs/unlisted-created-tab'
import { terminalCreateCopy } from './mobile-session-terminal-create-copy'
import type { MobileSessionTerminalCreateScope } from './mobile-session-terminal-create-scope'

type Scope = Pick<
  MobileSessionTerminalCreateScope,
  'creation' | 'feedback' | 'selection' | 'tabState'
>

// Made but never listed: the tab in front before it comes back.
const PENDING_TAB_LIMIT_MS = 8000

export function showPendingTerminal(scope: Scope, key: string, agent: string | undefined): void {
  scope.creation.setPendingTab({
    key,
    type: 'terminal',
    title: (agent && tuiAgentDisplayName(agent)) || terminalCreateCopy.terminalTitle(),
    agentId: agent ?? null,
    fromTabId: scope.tabState.activeSessionTabId,
    openTabIds: new Set(scope.tabState.sessionTabsRef.current.map((tab) => tab.id))
  })
}

/** The request is over: a tab still to be listed keeps its place a little longer, any other gives it up. */
export function settlePendingTerminal(scope: Scope, key: string, routeCurrent: boolean): void {
  const drop = () => dropPendingTab(scope.creation.setPendingTab, key)
  if (!routeCurrent) {
    drop()
    return
  }
  const { pendingSelectionRef } = scope.selection
  const selection = withoutUnansweredLaunch(pendingSelectionRef.current, key)
  pendingSelectionRef.current = selection
  if (selection?.kind === 'launched' || unlistedCreatedTab(selection)) {
    scope.feedback.scheduleDelayedAction(drop, PENDING_TAB_LIMIT_MS)
  } else {
    drop()
  }
}
