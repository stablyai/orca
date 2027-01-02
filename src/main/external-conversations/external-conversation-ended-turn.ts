import { isNativeChatUsageLimitContinue } from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import type {
  AgentJournalRenderItem,
  AgentJournalSnapshot
} from '#shared/agent-session/journal/agent-session-journal-types'
import {
  connectorReplyStampsOf,
  nonLiveSubmissionMessageIds,
  startedSubmissionMessageIds,
  supersededEmptyConversations,
  type ConnectorReplyStamp
} from '#shared/agent-session/journal/journal-connector-reply-turn'
import type { AgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import {
  latestStructuredAgentSessionAssistantMessage,
  latestStructuredAgentSessionFailure
} from '#shared/agent-session/requests/structured-agent-session-latest-request'
import {
  questionAskedWithoutWaiting,
  structuredAgentSessionTurnReply
} from '#shared/agent-session/requests/structured-agent-session-turn-reply'
import { plainReplyText } from '#shared/native-chat/transcript/folding/native-chat-repeated-bot-answer'
import { CODEX_ASYNC_QUESTION_TOOL } from '#shared/native-chat/input/questions/codex-async-question-input'
import type { AgentJournalTurnOpenerRows } from '#shared/agent-session/journal/agent-session-journal-turn-opener'
import type { ConversationChat } from './external-conversation-chat'
import {
  endedChatTurnOpener,
  endedChatTurnRow,
  latestTurnOpener,
  readEndedChatOpenerRows
} from './external-conversation-turn-opener'
import { journalTurnAnsweredMessages } from '#shared/agent-session/journal/journal-turn-answered-messages'
import { typedOnAnotherDevice } from '../bots/turns/bot-typed-in-orca'

// A chat's ended turn, read from its journal as of the turn's end.

export type EndedChatTurn = {
  opener?: AgentJournalRenderItem | null
  continuedMessages?: AgentJournalRenderItem[]
  originOpener?: AgentJournalRenderItem | null
  /** The openers of the other turns whose background work the same reply answers. */
  otherOriginOpeners?: (AgentJournalRenderItem | null | undefined)[]
  /** The background-task origin turn accepted a steer or paired-device send: never reuse its delivery id. */
  originAttributionSuppressed?: boolean
  lastAssistantMessage?: string
  /** Why the turn failed, as the chat's typed failure says, when it did. */
  failure?: AgentSessionFailureFact
  /** The turn's opening message by position, for when `opener` can't be resolved. */
  latestOpener?: AgentJournalRenderItem | null
  /** The turn row's journal key, the connector deliveries it answered, and the root prose written
   *  inside it, and whether a tool call inside it may have acted. */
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
  /** Conversations with a live follow-up handed into this turn or a later turn already open. */
  supersededEmpty?: ReadonlySet<string>
  /** Submission/card message ids in this window that are rejected or closed and will not run. */
  nonLiveMessageIds?: ReadonlySet<string>
  /** Submission/card message ids in this window whose request has already begun to run. */
  startedMessageIds?: ReadonlySet<string>
  /** Recomputes this turn's reply without async-question rows whose cards were shown; null if none matched. */
  withoutAsyncQuestions?: (
    shownIds: ReadonlySet<string>
  ) => Pick<EndedChatTurn, 'lastAssistantMessage' | 'turnProse' | 'turnBotProse'> | null
  /** True once a shown async question's text was omitted from this turn's reply. */
  promptShown?: true
}

const openingText = ({ body }: AgentJournalRenderItem): string | undefined =>
  body.kind === 'message' ? plainReplyText(body.blocks.slice(0, 1))?.trim() : undefined

function isTurnAsyncQuestion(item: AgentJournalRenderItem, turnItemId: string): boolean {
  return (
    item.turnScope?.kind === 'turn' &&
    item.turnScope.turnItemId === turnItemId &&
    item.body.kind === 'message' &&
    item.body.role === 'assistant' &&
    item.body.blocks.some(
      (block) => block.type === 'tool-call' && block.name === CODEX_ASYNC_QUESTION_TOOL
    )
  )
}

// A host Continue has no new mirror post. Follow only the sends the journal ties to earlier turns.
async function continuedMessages(
  journal: ReturnType<ConversationChat['journalReads']>,
  opener: AgentJournalRenderItem,
  cursor: AgentJournalCursor
) {
  const reads = await journal
  const seen = new Set<string>()
  while (true) {
    const send = await reads.acceptedSendOfRow(opener.itemId)
    const parent = send?.continuesTurnItemId
    if (send?.origin !== 'host' || !parent || seen.has(parent)) {
      return
    }
    seen.add(parent)
    const turn = await reads.turnAttribution(parent, cursor.sequence)
    if (turn.cursor.epoch !== cursor.epoch || !turn.opener || !turn.messages) {
      return
    }
    if (!isNativeChatUsageLimitContinue(turn.opener.body)) {
      return turn.messages
    }
    if (turn.messages.length !== 1) {
      return
    }
    opener = turn.opener
  }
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
            caller: 'ended-turn',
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
  const openerRows = await readEndedChatOpenerRows(() => chat.journalReads(sessionId), items)
  const opener = openerRows ? endedChatTurnOpener(openerRows, turnId) : undefined
  const row = endedChatTurnRow(items, turnId)
  const turn = readAgentJournalTurn(row?.body)
  const answered = turn?.answeredTurnItemIds ?? []
  // Words that also answer anything besides those turns' background work belong to no conversation.
  const originIds = turn?.originTurnItemId
    ? [turn.originTurnItemId]
    : row && !answered.includes(row.itemId)
      ? answered
      : []
  const continued =
    opener?.body.kind === 'message' &&
    !opener.body.connectorClaim &&
    isNativeChatUsageLimitContinue(opener.body)
      ? await continuedMessages(chat.journalReads(sessionId), opener, cursor).catch(() => undefined)
      : undefined
  const origins = await readOriginTurns(chat, sessionId, journal, openerRows, originIds)
  const [originOpener, ...otherOriginOpeners] = origins.map((origin) => origin.opener)
  const originAttributionSuppressed = origins.some(
    ({ opener: asked, messages }) =>
      asked && messages && (messages.length > 1 || messages.some(typedOnAnotherDevice))
  )
  const lastAssistantMessage = latestStructuredAgentSessionAssistantMessage(items)
  const failure = latestStructuredAgentSessionFailure(items, journal.submissions)
  return {
    ...(lastAssistantMessage ? { lastAssistantMessage } : {}),
    ...(failure ? { failure } : {}),
    latestOpener: latestTurnOpener(items),
    ...(opener === undefined ? {} : { opener }),
    ...(continued ? { continuedMessages: continued } : {}),
    ...(originOpener === undefined ? {} : { originOpener }),
    ...(otherOriginOpeners.length ? { otherOriginOpeners } : {}),
    ...(originAttributionSuppressed ? { originAttributionSuppressed: true } : {}),
    ...outboxTurn(items, journal, opener, turnId)
  }
}

type OriginTurn = {
  opener?: AgentJournalRenderItem | null
  messages?: readonly AgentJournalRenderItem[] | null
}

/** The requests that launched the background work a follow-up turn answers, and all their messages. */
async function readOriginTurns(
  chat: ConversationChat,
  sessionId: string,
  { submissions }: Pick<AgentJournalSnapshot, 'submissions'>,
  rows: AgentJournalTurnOpenerRows | null,
  originIds: readonly string[]
): Promise<OriginTurn[]> {
  const origins = new Map<string, OriginTurn>()
  for (const id of originIds) {
    const opener = rows && endedChatTurnOpener(rows, id)
    const row = opener && endedChatTurnRow(rows.items, id)
    if (row) {
      const messages = journalTurnAnsweredMessages(
        { items: rows.items, submissions },
        opener,
        row.itemId
      )
      origins.set(id, { opener, messages })
    }
  }
  const distant = originIds.filter((id) => !origins.has(id))
  if (distant.length > 0) {
    const read = await chat
      .journalReads(sessionId)
      .then((reads) => reads.turnAttributions(distant, Number.MAX_SAFE_INTEGER))
      .catch(() => [])
    distant.forEach((id, index) => origins.set(id, read[index] ?? {}))
  }
  return originIds.map((id) => origins.get(id) ?? {})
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
  fullJournal: Pick<AgentJournalSnapshot, 'items' | 'submissions'>,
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
  | 'supersededEmpty'
  | 'nonLiveMessageIds'
  | 'startedMessageIds'
  | 'withoutAsyncQuestions'
> {
  const row = endedChatTurnRow(items, turnId)
  const turnItemId = row?.itemId
  if (!turnItemId) {
    return {}
  }
  const lifecycle = readAgentJournalTurn(row.body)
  const { prose, botProse, toolsRan } = structuredAgentSessionTurnReply(items, turnItemId)
  const answered = journalTurnAnsweredMessages(
    { items, submissions: fullJournal.submissions },
    opener,
    turnItemId
  )
  const mayYield = lifecycle?.steered === true || !prose.trim() || !botProse.trim()
  const supersededEmpty = mayYield
    ? supersededEmptyConversations(fullJournal, turnItemId, opener?.itemId)
    : undefined
  const nonLiveMessageIds = mayYield
    ? nonLiveSubmissionMessageIds(fullJournal.submissions)
    : undefined
  const startedMessageIds = mayYield ? startedSubmissionMessageIds(fullJournal) : undefined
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
  const hasAsync = items.some((item) => isTurnAsyncQuestion(item, turnItemId))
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
    ...(answered.some(typedOnAnotherDevice) ? { typedByAnother: true as const } : {}),
    ...(supersededEmpty && supersededEmpty.size > 0 ? { supersededEmpty } : {}),
    ...(nonLiveMessageIds && nonLiveMessageIds.size > 0 ? { nonLiveMessageIds } : {}),
    ...(startedMessageIds && startedMessageIds.size > 0 ? { startedMessageIds } : {}),
    ...(hasAsync
      ? {
          withoutAsyncQuestions: (shownIds: ReadonlySet<string>) => {
            const shown = items.filter(
              (item) => shownIds.has(item.itemId) && isTurnAsyncQuestion(item, turnItemId)
            )
            if (shown.length === 0) {
              return null
            }
            // The card holds word-for-word copies of its question too, with or without its choices.
            const asked = shown.flatMap((row) => [
              openingText(row),
              questionAskedWithoutWaiting(row.body)
            ])
            const isCopy = ({ body }: AgentJournalRenderItem) => {
              const said =
                body.kind === 'message' && body.role === 'assistant' && plainReplyText(body.blocks)
              return said && asked.includes(said.trim())
            }
            const filtered = items.filter((item) => !shown.includes(item) && !isCopy(item))
            const stripped = structuredAgentSessionTurnReply(filtered, turnItemId)
            return {
              lastAssistantMessage: stripped.prose || undefined,
              turnProse: stripped.prose,
              turnBotProse: stripped.botProse
            }
          }
        }
      : {})
  }
}

/** The message that opened a turn, read from its own rows; undefined when they can't be read. */
export async function turnOpenerOf(
  chat: Pick<ConversationChat, 'journalReads'>,
  sessionId: string,
  turnId: string
): Promise<AgentJournalRenderItem | null | undefined> {
  const read = await chat
    .journalReads(sessionId)
    .then((reads) => reads.turnAttribution(turnId, Number.MAX_SAFE_INTEGER))
    .catch(() => null)
  return read ? read.opener : undefined
}
