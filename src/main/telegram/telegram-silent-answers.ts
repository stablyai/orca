// Answers a bot posted without a sound: which one still has to be made heard, and by whom.
import type {
  JournalConnectorReplyOutcome,
  JournalConnectorReplyRow
} from '#shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { TOOLS_RAN_NOTE } from '../connector-cloud/connector-reply-outcome-sentence'
import { isLocalDirectDeliveryId } from '../external-conversations/local-connector-replies'
import type { TelegramStateStore } from './telegram-state-store'

const SILENT_ANSWER_NOTICE = "I've replied above."

/** No request has an empty id, so this key holds what an ended request left to the next one. */
const HANDED_ON = ''

export const answerKeyOf = (row: JournalConnectorReplyRow, answerDeliveryId: string): string =>
  `${row.conversation.externalId}\0${answerDeliveryId}`

const LEFT_TO_ANOTHER_TURN: ReadonlySet<JournalConnectorReplyOutcome> = new Set([
  'unattributed',
  'stop_covered'
])

export const endsWithoutWords = (outcome: JournalConnectorReplyOutcome): boolean =>
  outcome === 'quiet' || outcome === 'no_answer' || LEFT_TO_ANOTHER_TURN.has(outcome)

/** The line that rings for a silent answer, and the post it quotes. */
export type SilentAnswerNotice = { text: string; messageId: number }

type Outbox = {
  journal: ConnectorReplyJournal
  telegramBotId: string
  stateStore: TelegramStateStore
  now: () => number
}

/**
 * The notice a request ending without words owes, for its own silent post or one handed on to it.
 * An end that leaves the answer to a later turn hands the post on while the conversation has another
 * request open; every open request ends some day, so the last one rings.
 */
export async function silentAnswerNotice(
  p: Outbox,
  group: readonly JournalConnectorReplyRow[]
): Promise<SilentAnswerNotice | null> {
  const first = group[0]!
  const { outcome, answerDeliveryId, toolsRan } = first.fill!
  if (!endsWithoutWords(outcome)) {
    return null
  }
  const handedOnKey = answerKeyOf(first, HANDED_ON)
  const messageId = [answerKeyOf(first, answerDeliveryId), handedOnKey]
    .map((key) => p.stateStore.getAnswerProgress(p.telegramBotId, key)?.silentMessageId)
    .find((id) => id !== undefined)
  if (messageId === undefined) {
    return null
  }
  if (LEFT_TO_ANOTHER_TURN.has(outcome) && (await hasAnotherOpenRequest(p.journal, group))) {
    await p.stateStore
      .saveAnswerProgress(
        p.telegramBotId,
        handedOnKey,
        { chunksSent: 0, posted: false, silentMessageId: messageId },
        p.now()
      )
      // On disk before this request's row goes: nothing else names the post to the next one.
      .then(() => p.stateStore.flush())
      .catch(() => undefined)
    return null
  }
  return {
    text: toolsRan ? `${SILENT_ANSWER_NOTICE} ${TOOLS_RAN_NOTE}` : SILENT_ANSWER_NOTICE,
    messageId
  }
}

/** A cut request may wait hours for its usage limit, so it doesn't count. When unsure, none: ring. */
async function hasAnotherOpenRequest(
  journal: ConnectorReplyJournal,
  group: readonly JournalConnectorReplyRow[]
): Promise<boolean> {
  const { account, conversation, sessionId } = group[0]!
  const ending = new Set(group.map((row) => row.deliveryId))
  const rows = await journal.read(sessionId).catch(() => [])
  return rows.some(
    (row) =>
      row.account === account &&
      row.conversation.externalId === conversation.externalId &&
      !ending.has(row.deliveryId) &&
      !isLocalDirectDeliveryId(row.deliveryId) &&
      (!row.cut || row.claimMessageId !== undefined)
  )
}
