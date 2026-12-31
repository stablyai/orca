// Whose requests our own assistants' answers on Feishu/Lark were written for, so one that tags another
// of ours asks as that person. Kept in memory: after a restart an answer counts as its app's words.
import type {
  JournalConnectorReplyFill,
  JournalConnectorReplyRow
} from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import { isLocalDirectDeliveryId } from '../external-conversations/local-connector-replies'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkInboundMessageEvent } from './lark-ws-events'

const MAX_KEPT = 500
const MAX_REQUESTS = 10
const WAIT_MS = 1_500

type AnswerFill = Pick<JournalConnectorReplyFill, 'answerDeliveryId' | 'turnStartedAt'>
type OwnAnswer = { appId: string; botName: string; requests: readonly string[] }
const answers = new Map<string, OwnAnswer>()
const turns = new Map<string, readonly string[]>()
const paged = new Map<string, true>()
const sending = new Set<Promise<unknown>>()

function keep<V>(map: Map<string, V>, key: string, value: V): void {
  map.set(key, value)
  if (map.size > MAX_KEPT) {
    map.delete(map.keys().next().value!)
  }
}

/** Keeps the requests a starting turn answers, more of which may join it, for its interim replies. */
export function noteLarkTurn(externalId: string, at: number, requests: readonly string[]): void {
  // None for a turn that no message opened, such as one typed in Orca.
  if (requests.length > 0) {
    // Messages that begin a turn of their own joined no other.
    turnsOf(externalId)
      .filter(([, ids]) => ids.length <= MAX_REQUESTS && !requests.includes(ids[0]!))
      .forEach(([key, ids]) =>
        turns.set(
          key,
          ids.filter((id) => !requests.includes(id))
        )
      )
    // Told again under another date, it still has those that joined it.
    const known = turnsOf(externalId).findLast(([, ids]) => ids[0] === requests[0])?.[1] ?? []
    keep(turns, `${externalId}\0${at}`, [...new Set([...requests, ...known])])
  }
}

/** A later word on work a request started is that request's answer, though no message opened its turn. */
export function noteLarkReport({
  conversation,
  turnId,
  answerDeliveryId
}: Pick<
  Extract<ConversationEvent, { kind: 'turn-ended' }>,
  'conversation' | 'turnId' | 'answerDeliveryId'
>): void {
  if (conversation.source === 'lark' && turnId !== null && answerDeliveryId) {
    noteLarkTurn(conversation.externalId, turnId, [answerDeliveryId])
  }
}

/** The request the newest turn began with, which a file it sends is for. */
export const larkTurnRequest = (externalId: string): readonly string[] =>
  turnsOf(externalId).at(-1)?.[1].slice(0, 1) ?? []

const turnsOf = (externalId: string) =>
  [...turns].filter(([key]) => key.startsWith(`${externalId}\0`))

/** A message the chat took may join the running turn, whose words are then no one person's alone. */
export function noteLarkRequest(externalId: string, id: string): void {
  const known = turnsOf(externalId)
  if (known.some(([, ids]) => ids[0] === id)) {
    return
  }
  // Past the limit nobody is credited, so a longer list is left as it is.
  known
    .filter(([, ids]) => ids.length <= MAX_REQUESTS)
    .forEach(([key, ids]) => turns.set(key, [...new Set([...ids, id])]))
}

// Two apps in one group hear the same message under one id.
const answerKey = (key: JournalConnectorReplyRow['conversation'], fill: AnswerFill): string =>
  `${key.externalId}\0${fill.answerDeliveryId}`

/** Notes the answers of a page that isn't the whole outbox: one's requests can be on two pages. */
export function notePagedAnswers(page: readonly JournalConnectorReplyRow[], whole: boolean): void {
  if (!whole) {
    page.forEach((row) => row.fill && keep(paged, answerKey(row.conversation, row.fill), true))
  }
}

/** Whose requests a row answers; none when some may be missing, so nobody is credited alone. */
export function larkRequests(
  { conversation, fill }: Pick<JournalConnectorReplyRow, 'conversation'> & { fill: AnswerFill },
  ids: readonly string[]
): readonly string[] {
  // An interim reply's id is Orca's own, so its requests are those of its turn.
  if (ids.some(isLocalDirectDeliveryId)) {
    const noted = turns.get(`${conversation.externalId}\0${fill.turnStartedAt}`) ?? []
    return noted.length > MAX_REQUESTS ? [] : noted
  }
  return paged.has(answerKey(conversation, fill)) ? [] : ids
}

/** Sends one answer and keeps whose requests, by message id, it was written for. */
export async function sendOwnLarkAnswer(
  answer: OwnAnswer,
  send: () => Promise<string | undefined>
): Promise<string | undefined> {
  // A request another assistant of ours handed on is still its person's.
  const requests = [...new Set(answer.requests.flatMap((id) => answers.get(id)?.requests ?? [id]))]
  const sent = send()
  sending.add(sent)
  try {
    const messageId = await sent
    if (messageId && requests.length > 0) {
      keep(answers, messageId, { ...answer, requests })
    }
    return messageId
  } finally {
    sending.delete(sent)
  }
}

/**
 * `event` as the one person whose requests our own assistant wrote it for. Each app sees a person
 * under an id of its own, so this app reads those requests; one it can't read, or a second person,
 * leaves it the other app's own words.
 */
export async function asLarkAsker(
  event: LarkInboundMessageEvent,
  client: Pick<LarkRestClient, 'getMessage'> | null
): Promise<LarkInboundMessageEvent> {
  if (event.senderType === 'user' || event.chatType !== 'group' || !client) {
    return event
  }
  if (!answers.has(event.messageId) && sending.size > 0) {
    // Lark can deliver an answer before its own send returns the id.
    await Promise.race([
      Promise.allSettled(sending),
      new Promise((resolve) => setTimeout(resolve, WAIT_MS))
    ])
  }
  const answer = answers.get(event.messageId)
  if (!answer || answer.requests.length > MAX_REQUESTS) {
    return event
  }
  const read = { maxRateLimitRetries: 0, timeoutMs: WAIT_MS }
  const people = await Promise.all(
    answer.requests.map(async (id) => {
      const [request] = await client.getMessage(id, read)
      return request?.senderType === 'user' && !request.deleted ? request.senderId : undefined
    })
  ).catch(() => [])
  const [person] = people
  return person && people.every((id) => id === person)
    ? { ...event, writtenFor: { openId: person, appId: answer.appId, botName: answer.botName } }
    : event
}
