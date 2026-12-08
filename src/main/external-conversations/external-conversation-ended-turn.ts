import { readAgentJournalTurn } from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { AgentJournalCursor } from '../../shared/agent-session/journal/agent-session-journal-identity'
import type {
  AgentJournalRenderItem,
  AgentJournalSnapshot
} from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  connectorReplyStampsOf,
  type ConnectorReplyStamp
} from '../../shared/agent-session/journal/journal-connector-reply-turn'
import type { AgentSessionFailureFact } from '../../shared/agent-session/failures/agent-session-failure'
import {
  latestStructuredAgentSessionAssistantMessage,
  latestStructuredAgentSessionFailure
} from '../../shared/agent-session/requests/structured-agent-session-latest-request'
import { structuredAgentSessionTurnReply } from '../../shared/agent-session/requests/structured-agent-session-turn-reply'
import type { ConversationChat } from './external-conversation-chat'
import {
  endedChatTurnRow,
  latestTurnOpener,
  readEndedChatTurnOpener
} from './external-conversation-turn-opener'
import { journalTurnAnsweredMessages } from '../../shared/agent-session/journal/journal-turn-answered-messages'
import { typedOnAnotherDevice } from '../bots/bot-typed-in-orca'

// A chat's ended turn, read from its journal as of the turn's end.

export type EndedChatTurn = {
  opener?: AgentJournalRenderItem | null
  originOpener?: AgentJournalRenderItem | null
  lastAssistantMessage?: string
  /** Why the turn failed, as the chat's typed failure says, when it did. */
  failure?: AgentSessionFailureFact
  /** The turn's opening message by position, for when `opener` can't be resolved. */
  latestOpener?: AgentJournalRenderItem | null
  /** The turn row's journal key, the connector deliveries it answered, and the root prose written
   *  inside it (design item 125), and whether a tool call inside it may have acted. */
  turnItemId?: string
  turnStartedAt?: number
  /** The turn's row says Orca cancelled it only to take a newer message. */
  steered?: true
  stamps?: ConnectorReplyStamp[]
  turnProse?: string
  /** A bot's answer in it: its prose after its last tool call (structuredAgentSessionTurnReply). */
  turnBotProse?: string
  turnToolsRan?: boolean
  /** The turn answered a message besides its opener (a steer, a joined bot request): no one asker. */
  turnAnsweredOthers?: boolean
  turnHasLocalSteer?: true
  /** A paired device Orca can't place as the owner typed a message the turn answered (its opener,
   *  or a steer the provider took into it): the turn is never the owner's. */
  typedByAnother?: true
}

export async function endedTurn(
  chat: ConversationChat,
  sessionId: string,
  turnId: string,
  cursor?: AgentJournalCursor
): Promise<EndedChatTurn> {
  // The ended turn (or its refused send's row) through the head, with the sends that place it: a
  // tail page can end before the message, and the whole journal can be hundreds of MB.
  const journal = cursor
    ? await chat
        .journalReads(sessionId)
        .then((reads) =>
          reads.operationWindow({
            turnIds: [turnId],
            itemIds: [turnId],
            anchorsOnly: true,
            withoutToolOutput: true
          })
        )
        .then(({ snapshot }) => snapshot)
        .catch(() => null)
    : null
  if (
    !cursor ||
    !journal ||
    journal.cursor.epoch !== cursor.epoch ||
    journal.cursor.sequence < cursor.sequence
  ) {
    return {}
  }
  const items = journal.items.filter((item) => item.sequence <= cursor.sequence)
  const opener = await readEndedChatTurnOpener(() => chat.journalReads(sessionId), items, turnId)
  const originId = readAgentJournalTurn(endedChatTurnRow(items, turnId)?.body)?.originTurnItemId
  const originOpener = originId
    ? ((await readEndedChatTurnOpener(() => chat.journalReads(sessionId), items, originId)) ??
      (await turnOpenerOf(chat, sessionId, originId)))
    : undefined
  const lastAssistantMessage = latestStructuredAgentSessionAssistantMessage(items)
  const failure = latestStructuredAgentSessionFailure(items, journal.submissions)
  return {
    ...(lastAssistantMessage ? { lastAssistantMessage } : {}),
    ...(failure ? { failure } : {}),
    latestOpener: latestTurnOpener(items),
    ...(opener === undefined ? {} : { opener }),
    ...(originOpener === undefined ? {} : { originOpener }),
    ...outboxTurn(items, journal.submissions, opener, turnId)
  }
}

/** Whom an ended turn acts for, from its own rows by index (STA-16396 moves the other ends here).
 *  Empty, so nothing is proven, while the journal hasn't reached the turn's end or can't say. */
export async function endedTurnAttribution(
  chat: ConversationChat,
  sessionId: string,
  turnId: string,
  cursor?: AgentJournalCursor
): Promise<Pick<EndedChatTurn, 'opener' | 'stamps' | 'typedByAnother'>> {
  const read = cursor
    ? await chat
        .journalReads(sessionId)
        .then((reads) => reads.turnAttribution(turnId, cursor.sequence))
        .catch(() => null)
    : null
  if (
    !cursor ||
    !read?.stamps ||
    read.cursor.epoch !== cursor.epoch ||
    read.cursor.sequence < cursor.sequence
  ) {
    return {}
  }
  return {
    opener: read.opener,
    stamps: read.stamps,
    ...(read.messages?.some(typedOnAnotherDevice) ? { typedByAnother: true as const } : {})
  }
}

/** What the reply outbox reads of the turn: its row's journal key, the deliveries it answered, and
 *  the prose written inside it. */
function outboxTurn(
  items: readonly AgentJournalRenderItem[],
  submissions: AgentJournalSnapshot['submissions'],
  opener: AgentJournalRenderItem | null | undefined,
  turnId: string
): Pick<
  EndedChatTurn,
  | 'turnItemId'
  | 'turnStartedAt'
  | 'steered'
  | 'stamps'
  | 'turnProse'
  | 'turnBotProse'
  | 'turnToolsRan'
  | 'turnAnsweredOthers'
  | 'turnHasLocalSteer'
  | 'typedByAnother'
> {
  const row = endedChatTurnRow(items, turnId)
  const turnItemId = row?.itemId
  if (!turnItemId) {
    return {}
  }
  const lifecycle = readAgentJournalTurn(row.body)
  const { prose, botProse, toolsRan } = structuredAgentSessionTurnReply(items, turnItemId)
  const answered = journalTurnAnsweredMessages({ items, submissions }, opener, turnItemId)
  const hasLocalSteer = answered.some(
    ({ itemId, body }) =>
      itemId !== opener?.itemId &&
      body.kind === 'message' &&
      body.role === 'user' &&
      body.origin !== 'connector' &&
      !body.connectorDelivery &&
      !body.connectorConversation &&
      !body.connectorClaim?.origin.length
  )
  return {
    turnItemId,
    ...(lifecycle?.startedAt !== undefined ? { turnStartedAt: lifecycle.startedAt } : {}),
    ...(lifecycle?.steered ? { steered: true as const } : {}),
    stamps: connectorReplyStampsOf(opener, answered),
    turnProse: prose,
    turnBotProse: botProse,
    turnToolsRan: toolsRan,
    turnAnsweredOthers: answered.length > 1,
    ...(hasLocalSteer ? { turnHasLocalSteer: true as const } : {}),
    ...(answered.some(typedOnAnotherDevice) ? { typedByAnother: true as const } : {})
  }
}

type OpenerJournal = {
  journalReads(
    sessionId: string
  ): Promise<
    Pick<
      Awaited<ReturnType<ConversationChat['journalReads']>>,
      'canonicalItemIds' | 'operationWindow'
    >
  >
}

/** The message that opened a turn (or its background origin turn), read from its own rows; undefined when unreadable. */
export async function turnOpenerOf(
  chat: OpenerJournal,
  sessionId: string,
  turnId: string,
  followOrigin = true
): Promise<AgentJournalRenderItem | null | undefined> {
  const reads = await chat.journalReads(sessionId).catch(() => null)
  const window = await reads
    ?.operationWindow({
      turnIds: [turnId],
      itemIds: [turnId],
      anchorsOnly: true,
      withoutToolOutput: true
    })
    .catch(() => null)
  if (!reads || !window) {
    return undefined
  }
  const opener = await readEndedChatTurnOpener(async () => reads, window.snapshot.items, turnId)
  const originId =
    followOrigin && opener?.body.kind !== 'message'
      ? readAgentJournalTurn(endedChatTurnRow(window.snapshot.items, turnId)?.body)
          ?.originTurnItemId
      : undefined
  if (!originId || originId === turnId) {
    return opener
  }
  return (
    (await readEndedChatTurnOpener(async () => reads, window.snapshot.items, originId)) ??
    turnOpenerOf(chat, sessionId, originId, false)
  )
}
