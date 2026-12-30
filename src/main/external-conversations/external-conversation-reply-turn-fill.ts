import type {
  AgentJournalRenderItem,
  AgentJournalSnapshot
} from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalConnectorDelivery } from '../../shared/agent-session/journal/agent-journal-bot-message-fields'
import {
  connectorReplyTurnStamps,
  nonLiveSubmissionMessageIds,
  startedSubmissionMessageIds,
  supersededEmptyConversations
} from '../../shared/agent-session/journal/journal-connector-reply-turn'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { structuredAgentSessionTurnReply } from '../../shared/agent-session/requests/structured-agent-session-turn-reply'
import { structuredAgentSessionTurnFailure } from '../../shared/agent-session/requests/structured-agent-session-turn-failure'
import { agentSessionFailureSentence } from '#shared/agent-session/failures/agent-session-failure-words'
import { compacted } from './external-conversation-direct-command'
import { connectorFailure } from './external-conversation-failure'
import type { ConversationReplyFill } from './external-conversation-reply-fill'
import type { ReplyRecoveryChat } from './external-conversation-reply-recovery'
import { turnVerdictOf } from './external-conversation-reply-evidence'
import { readEndedChatTurnOpener } from './external-conversation-turn-opener'

/** Fills the rows a turn with a verdict answered; returns those one without a verdict claims
 *  (unresolved), or a cut turn's (cut). */
export async function fillRecoveredTurn(
  chat: Pick<ReplyRecoveryChat, 'journalReads'>,
  sessionId: string,
  snapshot: AgentJournalSnapshot,
  turn: AgentJournalRenderItem,
  deps: {
    fillTurn: ConversationReplyFill
    isBot: (sessionId: string) => boolean
    agentOf: (sessionId: string) => string
  }
): Promise<{ kind: 'unresolved' | 'cut'; stamps: AgentJournalConnectorDelivery[] }> {
  const record = readAgentJournalTurn(turn.body)
  const outcome = readAgentJournalTurnOutcome(record)
  const items = snapshot.items.filter((item) => item.sequence <= turn.sequence)
  const opener = await readEndedChatTurnOpener(
    () => chat.journalReads(sessionId),
    items,
    turn.itemId
  )
  const stamps = connectorReplyTurnStamps(snapshot, opener, turn.itemId)
  if (!outcome) {
    // Running or unverifiable: its requests stay unfilled and watched. Cut by a restart or
    // an exit: owed to a continuation until this start's continuations settled.
    const verdict = turnVerdictOf(turn)
    return {
      kind: verdict === 'interruption' || verdict === 'unconfirmed' ? 'cut' : 'unresolved',
      stamps
    }
  }
  if (stamps.length > 0) {
    // A `!compact` has no words of its own: Orca says how it went, a failure as the chat shows it.
    const command = opener?.body.kind === 'message' && opener.body.command
    const fact = structuredAgentSessionTurnFailure(snapshot.items, turn.itemId)
    const failure =
      outcome === 'failure' ? connectorFailure(fact, deps.agentOf(sessionId), sessionId) : undefined
    const said =
      command && outcome === 'success'
        ? compacted()
        : command && fact && failure?.category === 'agent_error'
          ? agentSessionFailureSentence(fact, 'row')
          : null
    const reply = said
      ? { prose: said, toolsRan: false, bot: false }
      : turnReplyOf(snapshot.items, turn.itemId, deps.isBot(sessionId))
    const mayYield = record?.steered === true || !reply.prose.trim()
    const supersededEmpty = mayYield
      ? supersededEmptyConversations(snapshot, turn.itemId, opener?.itemId)
      : undefined
    const nonLiveMessageIds = mayYield
      ? nonLiveSubmissionMessageIds(snapshot.submissions)
      : undefined
    const startedMessageIds = mayYield ? startedSubmissionMessageIds(snapshot) : undefined
    await deps.fillTurn({
      sessionId,
      turnItemId: turn.itemId,
      stamps,
      ...(opener ? { openerItemId: opener.itemId } : {}),
      outcome: said ? 'success' : outcome,
      ...(record?.steered ? { steered: true as const } : {}),
      postsSince: record?.startedAt ?? turn.observedAt,
      ...(record?.completedAt ? { postsUntil: record.completedAt } : {}),
      ...reply,
      ...(supersededEmpty && supersededEmpty.size > 0 ? { supersededEmpty } : {}),
      ...(nonLiveMessageIds && nonLiveMessageIds.size > 0 ? { nonLiveMessageIds } : {}),
      ...(startedMessageIds && startedMessageIds.size > 0 ? { startedMessageIds } : {}),
      links: [],
      ...(failure && !said ? { failure } : {})
    })
  }
  return { kind: 'unresolved', stamps: [] }
}

/** A recovered turn's words, as the live end reads them for a bot or another chat. */
function turnReplyOf(items: AgentJournalSnapshot['items'], turnItemId: string, bot: boolean) {
  const { prose, botProse, toolsRan } = structuredAgentSessionTurnReply(items, turnItemId)
  return bot ? { prose: botProse, earlierProse: prose, toolsRan, bot } : { prose, toolsRan, bot }
}
