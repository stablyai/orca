// Why a connector conversation's agent couldn't do what was asked, from the chat's typed failure facts
// and public provider messages, in the categories the connectors word.
import {
  readAgentSessionFailureFact,
  type AgentSessionFailureFact,
  type AgentSessionFailureKind
} from '../../shared/agent-session/failures/agent-session-failure'
import type {
  ConnectorFailure,
  ConnectorFailureCategory
} from '../../shared/connectors/connector-cloud-contract'
import { publicProviderError } from '../../shared/connectors/connector-failure-contract'
import { tuiAgentDisplayName } from '../../shared/agent-launch/catalog/tui-agent-display-names'
import { usageLimitModelFamily } from '../../shared/agent-session/failures/agent-session-usage-limit'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { refused, type Delivery } from './external-conversation-types'
import { isRootAgentJournalItem } from '../../shared/agent-session/journal/agent-session-journal-producer'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../shared/agent-session/journal/agent-session-journal-types'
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
  deps?: { store?: { getConversation(sessionId: string): { provider?: string } | null } }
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
): { outcome: 'failed'; failure?: ConnectorFailure } | null {
  const queued =
    send.keptAsQueuedMessageId !== undefined ||
    (send.queuedMessageId !== undefined && queuedHandOffOutcome(send) === 'waiting')
  return queued ? null : { outcome: 'failed', ...rejectionOf(send) }
}

function publicReason(text: string) {
  switch (text) {
    case 'API Error: 503 All accounts are temporarily unavailable':
    case 'API Error: 503 All accounts are temporarily unavailable.':
      return 'Service temporarily unavailable (503)'
    case 'API Error: 500 Internal server error':
      return 'API Error: 500 Internal Server Error'
    default:
      return publicProviderError(text)
  }
}

// Claude can end a turn with an untyped provider result. Only its own root error row is eligible.
export function claudeResultFailureFact(
  items: readonly AgentJournalRenderItem[],
  turnItemId: string | undefined
): AgentSessionFailureFact | undefined {
  if (!turnItemId) {
    return undefined
  }
  const body = items.findLast(
    (item) =>
      item.turnScope?.kind === 'turn' &&
      item.turnScope.turnItemId === turnItemId &&
      isRootAgentJournalItem(item) &&
      item.body.kind === 'status' &&
      item.body.tone === 'error'
  )?.body
  if (
    body?.kind !== 'status' ||
    body.failure ||
    body.providerFrame?.provider !== 'claude' ||
    !body.providerFrame.kind.startsWith('message:result:')
  ) {
    return undefined
  }
  const text = publicReason(body.text)
  return text ? { kind: 'providerResponseFailed', detail: { audience: 'person', text } } : undefined
}

export function connectorFailure(
  fact: AgentSessionFailureFact | undefined,
  agent: string,
  sessionId?: string
): ConnectorFailure {
  const agentName = tuiAgentDisplayName(agent)
  const category = (fact && CATEGORY_OF[fact.kind]) ?? 'agent_error'
  const providerError =
    (fact?.kind === 'providerResponseFailed' ||
      fact?.kind === 'providerRejected' ||
      fact?.kind === 'providerUnavailable') &&
    fact.detail?.audience === 'person'
      ? publicReason(fact.detail.text)
      : undefined
  const limit = fact?.kind === 'usageLimitReached' ? fact.usageLimit : undefined
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  // A per-model limit names its model from the chat's, so the thread doesn't read it as the account's.
  const model =
    limit?.window === 'weeklyModel' && sessionId
      ? usageLimitModelFamily(
          getStructuredAgentSessionHost()?.deps.store.getConversation(sessionId)?.options?.model
        )
      : undefined
  return {
    category,
    ...(providerError ? { providerError } : {}),
    ...(agentName ? { agentName } : {}),
    ...(limit ? { usageLimit: model ? { ...limit, model } : limit } : {}),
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
  const agent = chat.deps?.store?.getConversation(link.sessionId)?.provider ?? link.agent
  return refused('agent_not_reachable', fact && connectorFailure(fact, agent, link.sessionId))
}
