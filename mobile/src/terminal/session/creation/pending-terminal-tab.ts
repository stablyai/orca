import { tuiAgentDisplayName } from '#shared/agent-launch/catalog/tui-agent-display-names'
import { dropPendingTab } from '../../../session/tabs/pending-new-tab'
import { unlistedCreatedTab } from '../../../session/tabs/unlisted-created-tab'
import { terminalCreateCopy } from './mobile-session-terminal-create-copy'
import type { MobileSessionTerminalCreateScope } from './mobile-session-terminal-create-scope'

type Scope = Pick<
  MobileSessionTerminalCreateScope,
  'creation' | 'feedback' | 'selection' | 'tabState'
>

// Made but never listed: the tab in front before it comes back.
const PENDING_TAB_LIMIT_MS = 8000

/** The result ends it once the request is over: a tab still to be listed keeps its place a little longer. */
export function showPendingTerminal(
  scope: Scope,
  key: string,
  agent: string | undefined,
  agentLabel?: string
): () => void {
  const { pendingSelectionRef } = scope.selection
  const { setPendingTab } = scope.creation
  const earlier = unlistedCreatedTab(pendingSelectionRef.current)
  setPendingTab({
    key,
    type: 'terminal',
    title:
      agentLabel?.trim() ||
      (agent && tuiAgentDisplayName(agent)) ||
      terminalCreateCopy.terminalTitle(),
    agentId: agent ?? null,
    fromTabId: scope.tabState.activeSessionTabId,
    openTabIds: new Set(scope.tabState.sessionTabsRef.current.map((tab) => tab.id))
  })
  return () => {
    const selection = pendingSelectionRef.current
    const created = unlistedCreatedTab(selection)
    const drop = () => dropPendingTab(setPendingTab, key)
    if (
      (selection?.kind === 'launched' && selection.lock === key) ||
      (created !== null && created.id !== earlier?.id)
    ) {
      scope.feedback.scheduleDelayedAction(drop, PENDING_TAB_LIMIT_MS)
    } else {
      drop()
    }
  }
}
