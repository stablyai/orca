// Why a connector conversation's agent couldn't do what was asked, from the chat's typed failure facts
// (never its text), in the categories the connectors word.
import {
  readAgentSessionFailureFact,
  type AgentSessionFailureFact,
  type AgentSessionFailureKind
} from '../../shared/agent-session/failures/agent-session-failure'
import type {
  ConnectorFailure,
  ConnectorFailureCategory
} from '../../shared/connectors/connector-cloud-contract'
import { tuiAgentDisplayName } from '../../shared/agent-launch/catalog/tui-agent-display-names'
import { refused, type Delivery } from './external-conversation-types'
import type { AgentJournalSubmission } from '../../shared/agent-session/journal/agent-session-journal-types'
import { queuedHandOffOutcome } from '../native-chat/agent-session-journal/projection/journal-dispatch-settlement'
import type { JournalSqlReads } from '../native-chat/agent-session-journal/journal-sql-reads'
import {
  personStopTookBack,
  stopMayHaveRejected,
  type RejectedSend,
  type SavedStop
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-stop-rule'

// Each a different next step for the owner; any other kind is the agent's own error.
const CATEGORY_OF: Partial<Record<AgentSessionFailureKind, ConnectorFailureCategory>> = {
  notSignedIn: 'signed_out',
  usageLimitReached: 'usage_limit',
  cliMissing: 'not_set_up',
  runtimeNotInstalled: 'not_set_up',
  agentCommandNotRunnable: 'not_set_up',
  claudeAccountFolderMissing: 'not_set_up',
  claudeAccountSetupFailed: 'not_set_up',
  launchFolderMissing: 'folder_missing'
}

type StopReadingChat = {
  journalReads(sessionId: string): Promise<Pick<JournalSqlReads, 'latestStop'>>
}

/** The chat's latest saved Stop; unreadable reads as none, so the send keeps its failure. */
export async function savedStop(chat: StopReadingChat, sessionId: string): Promise<SavedStop> {
  try {
    return (await (await chat.journalReads(sessionId)).latestStop())?.event ?? null
  } catch (error) {
    console.warn('[connectors] could not read the chat’s latest Stop', error)
    return null
  }
}

/** A rejected send's recovered end, failed with why; none while its card waits in the queue
 *  again, whose own run answers its rows. A person's Stop already told its rows when it took the
 *  send back (journal-connector-stop-withdrawal). */
export function rejectedSendVerdict(
  send: AgentJournalSubmission,
  rejectionOf: (send: AgentJournalSubmission) => { failure?: ConnectorFailure }
): { outcome: 'failed'; failure?: ConnectorFailure } | { outcome: 'not_found' } | null {
  if (pausedBeforeAgent(send)) {
    return { outcome: 'not_found' }
  }
  const queued =
    send.keptAsQueuedMessageId !== undefined ||
    (send.queuedMessageId !== undefined && queuedHandOffOutcome(send) === 'waiting')
  return queued ? null : { outcome: 'failed', ...rejectionOf(send) }
}

/**
 * A send paused before it reached the agent (its model is gone after a sign-in change): no run of it
 * or its card answers the requests it carried, so they close not_found, as a request the chat no
 * longer has, with no failure. That ends no turn on the thread and offers no Resume or Send again on
 * any server (P1-R6); its rejection's transaction closes them first
 * (closePausedJournalConnectorReplies), and this is recovery's backstop.
 */
export function pausedBeforeAgent(send: Pick<AgentJournalSubmission, 'rejection'>): boolean {
  return send.rejection?.kind === 'selectionUnavailableAfterSignInChange'
}

export function connectorFailure(
  fact: AgentSessionFailureFact | undefined,
  agent: string
): ConnectorFailure {
  const agentName = tuiAgentDisplayName(agent)
  const limit = fact?.kind === 'usageLimitReached' ? fact.usageLimit : undefined
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  return {
    category: (fact && CATEGORY_OF[fact.kind]) ?? 'agent_error',
    ...(agentName ? { agentName } : {}),
    ...(limit ? { usageLimit: limit } : {}),
    ...(timeZone ? { timeZone } : {})
  }
}

/** Why the connector hears a send the chat rejected: stopped for a person's Stop, else why it failed. */
export async function rejectedSendRefusal(
  chat: StopReadingChat,
  link: { sessionId: string; agent: string },
  send: RejectedSend | null | undefined
): Promise<Delivery> {
  // Read just after the rejection, so the latest Stop is the one that could have caused it.
  if (send && stopMayHaveRejected(send)) {
    if (personStopTookBack(send, await savedStop(chat, link.sessionId))) {
      return refused('conversation_cancelled')
    }
  }
  const fact = readAgentSessionFailureFact(send?.rejection)
  return refused('agent_not_reachable', fact && connectorFailure(fact, link.agent))
}
