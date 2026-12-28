import { agentVerdictDisplayMark } from '#shared/agent-status/lifecycle/agent-main-agent-verdict'
import type { AgentTurnOutcome } from '#shared/agent-status/lifecycle/agent-turn-outcome'
import { isAgentNeedsInputAlert } from '#shared/notifications/mobile-push-alert'
import type { NotificationEventSource } from '#shared/notifications/notification-settings-types'
import type { AppState } from '@/store/types'
import { isTurnKeptUnread } from './agent-attention-acknowledgement'
import type { AgentAttentionUnreadWrite } from './agent-attention-policy'

type QuietTurnEndState = Pick<
  AppState,
  'settings' | 'agentStatusByPaneKey' | 'manuallyUnreadTurnsByPaneKey' | 'acknowledgeAgents'
>

/** With unread kept for turns that need the person, one that finished without failing is not one of them.
 *  `outcome` is the turn's own, when its report carried one; the row may be stale or missing. */
function endsQuietly(
  state: QuietTurnEndState,
  paneKey: string | null,
  outcome?: AgentTurnOutcome
): boolean {
  if (state.settings?.notifications?.unreadOnlyWhenAgentNeedsInput !== true) {
    return false
  }
  const ended = outcome
    ? { state: 'done' as const, mainAgent: { state: 'done' as const, outcome } }
    : paneKey !== null && state.agentStatusByPaneKey.get(paneKey)
  return !ended || agentVerdictDisplayMark(ended) !== 'failed'
}

/** A quiet turn is born read, unless a hook asked for the person on it or they marked it unread. */
export function readQuietTurnEnd(
  state: QuietTurnEndState,
  paneKey: string,
  outcome?: AgentTurnOutcome
): void {
  if (
    endsQuietly(state, paneKey, outcome) &&
    !state.agentStatusByPaneKey.get(paneKey)?.userAttention &&
    !isTurnKeptUnread(state, paneKey)
  ) {
    // No journal read: the chat's own banner still follows its toggle.
    state.acknowledgeAgents([paneKey], [])
  }
}

/** Marks a settled turn or request unread, unless the turn ended quietly. */
export function writeAttentionUnread(
  state: QuietTurnEndState & Pick<AppState, 'markAgentAttentionUnread'>,
  write: AgentAttentionUnreadWrite,
  source: NotificationEventSource,
  agentState: string | undefined,
  outcome?: AgentTurnOutcome
): void {
  const onlyEnded = source === 'agent-task-complete' && !isAgentNeedsInputAlert(source, agentState)
  if (!onlyEnded || !endsQuietly(state, write.subjectKey, outcome)) {
    state.markAgentAttentionUnread(write)
  } else if (write.subjectKey !== null) {
    readQuietTurnEnd(state, write.subjectKey, outcome)
  }
}
