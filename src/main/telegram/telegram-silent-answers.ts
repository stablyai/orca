// Answers a bot posted without a sound: which one still has to be made heard, and by whom.
import type {
  JournalConnectorReplyOutcome,
  JournalConnectorReplyRow
} from '#shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { TOOLS_RAN_NOTE } from '../connector-cloud/connector-reply-outcome-sentence'
import { isLocalDirectDeliveryId } from '../external-conversations/local-connector-replies'
import type { TelegramAnswerProgress } from './telegram-answer-progress'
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
  progress: TelegramAnswerProgress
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
  // Unread, the state would look like no silent post: the end waits for a retry instead.
  await p.stateStore.load()
  const handedOnKey = answerKeyOf(first, HANDED_ON)
  const silentPost = (key: string) =>
    p.stateStore.getAnswerProgress(p.telegramBotId, key)?.silentMessageId ?? 0
  // Unread, no other request is known to be open, so the notice rings.
  const rows = await p.journal.read(first.sessionId).catch(() => [])
  // One answer may cover several requests, more than a page holds, and the post be under any.
  const requests = [...group, ...rows]
    .filter(
      (row) =>
        answerKeyOf(row, row.fill?.answerDeliveryId ?? '') === answerKeyOf(first, answerDeliveryId)
    )
    .map((row) => row.deliveryId)
  const own = Math.max(
    ...[answerDeliveryId, ...requests].map((id) => silentPost(answerKeyOf(first, id)))
  )
  const messageId = Math.max(own, silentPost(handedOnKey))
  // Without a post of its own, an unanswered request says so: that line rings too.
  if (messageId === 0 || (outcome === 'no_answer' && own === 0)) {
    return null
  }
  if (LEFT_TO_ANOTHER_TURN.has(outcome) && hasAnotherOpenRequest(p, group, rows)) {
    // On disk before this request's row goes: nothing else names the post to the next one.
    const handedOn = await p.stateStore
      .saveAnswerProgress(
        p.telegramBotId,
        handedOnKey,
        { chunksSent: 0, posted: false, silentMessageId: messageId },
        p.now()
      )
      .then(() => p.stateStore.flush())
      .then(
        () => true,
        () => false
      )
    if (handedOn) {
      return null
    }
  }
  return {
    text: toolsRan ? `${SILENT_ANSWER_NOTICE} ${TOOLS_RAN_NOTE}` : SILENT_ANSWER_NOTICE,
    messageId
  }
}

/** The request a post may be silent for: only one still to end, as its end is what rings for it. */
export async function silentRequestOf(
  p: Outbox,
  post: JournalConnectorReplyRow
): Promise<string | undefined> {
  const silentFor = post.fill?.silentFor
  if (!silentFor) {
    return undefined
  }
  const keys = [{ account: post.account, deliveryId: silentFor }]
  // A state file that can't be read couldn't remember the post for that end either.
  const [request] = await p.stateStore
    .load()
    .then(() => p.journal.read(undefined, { keys }))
    .catch(() => [])
  return request && !isSettled(p, request) ? silentFor : undefined
}

/** Its end was handled already; only its row is still to go. */
function isSettled(p: Outbox, row: JournalConnectorReplyRow): boolean {
  if (!row.fill) {
    return false
  }
  const key = answerKeyOf(row, row.fill.answerDeliveryId)
  return (
    p.progress.get(key).posted ||
    p.stateStore.getAnswerProgress(p.telegramBotId, key)?.posted === true
  )
}

/** A cut request may wait hours for its usage limit, so it doesn't count. */
function hasAnotherOpenRequest(
  p: Outbox,
  group: readonly JournalConnectorReplyRow[],
  rows: readonly JournalConnectorReplyRow[]
): boolean {
  const { account, conversation, fill } = group[0]!
  const ending = new Set(group.map((row) => row.deliveryId))
  return rows.some(
    (row) =>
      row.account === account &&
      row.conversation.externalId === conversation.externalId &&
      !ending.has(row.deliveryId) &&
      row.fill?.answerDeliveryId !== fill!.answerDeliveryId &&
      !isLocalDirectDeliveryId(row.deliveryId) &&
      !isSettled(p, row) &&
      (!row.cut || row.claimMessageId !== undefined)
  )
}
