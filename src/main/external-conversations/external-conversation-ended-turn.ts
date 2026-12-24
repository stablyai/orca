import { parseAgentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { readAgentJournalTurn } from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { AgentJournalCursor } from '../../shared/agent-session/journal/agent-session-journal-identity'
import type {
  AgentJournalRenderItem,
  AgentJournalSnapshot
} from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  connectorReplyStampsOf,
  nonLiveSubmissionMessageIds,
  startedSubmissionMessageIds,
  supersededEmptyConversations,
  type ConnectorReplyStamp
} from '../../shared/agent-session/journal/journal-connector-reply-turn'
import type { AgentSessionFailureFact } from '../../shared/agent-session/failures/agent-session-failure'
import {
  latestStructuredAgentSessionAssistantMessage,
  latestStructuredAgentSessionFailure
} from '../../shared/agent-session/requests/structured-agent-session-latest-request'
import { structuredAgentSessionTurnReply } from '../../shared/agent-session/requests/structured-agent-session-turn-reply'
import { CODEX_ASYNC_QUESTION_TOOL } from '../../shared/native-chat/input/questions/codex-async-question-input'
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
  /** On a turn the agent opened without saying whose work it ends: the chat's one outside asker. */
  onlyAsker?: { source: string; externalId: string }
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

/** Agents whose own turns name no request, so the chat's only asker gets the answer. */
const ANSWERS_ONLY_ASKER: ReadonlySet<string> = new Set(['pi', 'opencode'])

function openedUnnamed(row: AgentJournalRenderItem | undefined): boolean {
  const id = row && parseAgentJournalItemKey(row.itemId)
  return (
    id?.provider === 'legacy' &&
    ANSWERS_ONLY_ASKER.has(id.agent) &&
    readAgentJournalTurn(row?.body)?.userItemId === row?.itemId
  )
}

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
  const originInWindow = originId
    ? await readEndedChatTurnOpener(() => chat.journalReads(sessionId), items, originId)
    : undefined
  const originRead =
    originId && !originInWindow
      ? await chat
          .journalReads(sessionId)
          .then((reads) => reads.turnAttribution(originId, Number.MAX_SAFE_INTEGER))
          .catch(() => null)
      : null
  const originOpener = originId ? (originInWindow ?? originRead?.opener) : undefined
  const originRow = originId && originInWindow ? endedChatTurnRow(items, originId) : undefined
  const originMessages = originRow
    ? journalTurnAnsweredMessages(
        { items, submissions: journal.submissions },
        originInWindow,
        originRow.itemId
      )
    : originRead?.messages
  const originAttributionSuppressed = Boolean(
    originOpener &&
    originMessages &&
    (originMessages.length > 1 || originMessages.some(typedOnAnotherDevice))
  )
  const onlyAsker = openedUnnamed(endedChatTurnRow(items, turnId))
    ? await chat
        .journalReads(sessionId)
        .then((reads) => reads.onlyAsker(cursor.sequence))
        .catch(() => null)
    : null
  const lastAssistantMessage = latestStructuredAgentSessionAssistantMessage(items)
  const failure = latestStructuredAgentSessionFailure(items, journal.submissions)
  return {
    ...(lastAssistantMessage ? { lastAssistantMessage } : {}),
    ...(failure ? { failure } : {}),
    latestOpener: latestTurnOpener(items),
    ...(opener === undefined ? {} : { opener }),
    ...(originOpener === undefined ? {} : { originOpener }),
    ...(onlyAsker ? { onlyAsker } : {}),
    ...(originAttributionSuppressed ? { originAttributionSuppressed: true } : {}),
    ...outboxTurn(items, journal, opener, turnId)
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
  const emptyCandidate = !prose.trim() || !botProse.trim()
  const supersededEmpty = emptyCandidate
    ? supersededEmptyConversations(fullJournal, turnItemId, opener?.itemId)
    : undefined
  const nonLiveMessageIds = emptyCandidate
    ? nonLiveSubmissionMessageIds(fullJournal.submissions)
    : undefined
  const startedMessageIds = emptyCandidate ? startedSubmissionMessageIds(fullJournal) : undefined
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
            const filtered = items.filter(
              (item) => !(shownIds.has(item.itemId) && isTurnAsyncQuestion(item, turnItemId))
            )
            if (filtered.length === items.length) {
              return null
            }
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
