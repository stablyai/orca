import {
  agentVerdictDisplayMark,
  type AgentMainAgentVerdictSource
} from '#shared/agent-status/lifecycle/agent-main-agent-verdict'
import { isAgentNeedsInputAlert } from '#shared/notifications/mobile-push-alert'
import type { NotificationEventSource } from '#shared/notifications/notification-settings-types'
import { resolveProgramStatusPresentation } from '#shared/program-status/presentation'
import type { AppState } from '@/store/types'
import { isTurnKeptUnread } from './agent-attention-acknowledgement'
import type { AgentAttentionUnreadWrite } from './agent-attention-policy'

type QuietTurnEndState = Pick<
  AppState,
  'settings' | 'agentStatusByPaneKey' | 'manuallyUnreadTurnsByPaneKey' | 'acknowledgeAgents'
>

/** With unread kept for turns that need the person, one that finished without failing is not one of them.
 *  `reported` is the turn's own end, when the news carried one; the row may be stale or missing. */
function endsQuietly(
  state: QuietTurnEndState,
  paneKey: string | null,
  reported?: AgentMainAgentVerdictSource
): boolean {
  if (state.settings?.notifications?.unreadOnlyWhenAgentNeedsInput !== true) {
    return false
  }
  const row = paneKey === null ? undefined : state.agentStatusByPaneKey.get(paneKey)
  const ended = reported ?? row
  // A program can still wait for a sign-in after its turn.
  const programAsks =
    row && resolveProgramStatusPresentation({ ...row, state: 'done' }).attention !== undefined
  return !programAsks && (!ended || agentVerdictDisplayMark(ended) !== 'failed')
}

/** A quiet turn is born read, unless a hook asked for the person on it or they marked it unread. */
export function readQuietTurnEnd(
  state: QuietTurnEndState,
  paneKey: string,
  reported?: AgentMainAgentVerdictSource
): void {
  if (
    endsQuietly(state, paneKey, reported) &&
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
  reported?: AgentMainAgentVerdictSource
): void {
  const onlyEnded = source === 'agent-task-complete' && !isAgentNeedsInputAlert(source, agentState)
  if (!onlyEnded || !endsQuietly(state, write.subjectKey, reported)) {
    state.markAgentAttentionUnread(write)
  } else if (write.subjectKey !== null) {
    readQuietTurnEnd(state, write.subjectKey, reported)
  }
}
