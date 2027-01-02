// Whose requests our own assistants' answers on Feishu/Lark were written for, so one that tags another
// of ours asks as that person. Kept in memory: after a restart an answer counts as its app's words.
import type {
  JournalConnectorReplyFill,
  JournalConnectorReplyRow
} from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { isRewordedMessage } from '../native-chat/agent-session-wire/delivery/reworded-deliveries'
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
const work = new Map<string, readonly string[]>()
const paged = new Map<string, true>()
const sending = new Set<Promise<unknown>>()

function keep<V>(map: Map<string, V>, key: string, value: V): void {
  map.set(key, value)
  if (map.size > MAX_KEPT) {
    map.delete(map.keys().next().value!)
  }
}

/** Keeps the requests a turn answers, which its interim words and files quote. */
export function noteLarkTurn(externalId: string, at: number, requests: readonly string[]): void {
  // None for a turn that no message opened, such as one typed in Orca.
  if (requests.length > 0) {
    keep(turns, `${externalId}\0${at}`, requests)
  }
}

/** The one request a turn's words before or after its answer count as, by Orca's own record of whose
 *  work they are; undefined when that is not one person's. */
export function noteLarkWork(externalId: string, turnId: number, request?: string): void {
  keep(work, `${externalId}\0${turnId}`, request ? [request] : [])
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
  if (conversation.source === 'lark' && turnId !== null) {
    noteLarkTurn(conversation.externalId, turnId, answerDeliveryId ? [answerDeliveryId] : [])
    noteLarkWork(conversation.externalId, turnId, answerDeliveryId)
  }
}

/** The request the newest turn began with, which a file it sends is for. */
export const larkTurnRequest = (externalId: string): readonly string[] =>
  turnsOf(externalId).at(-1)?.[1].slice(0, 1) ?? []

const turnsOf = (externalId: string) =>
  [...turns].filter(([key]) => key.startsWith(`${externalId}\0`))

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
    return work.get(`${conversation.externalId}\0${fill.turnStartedAt}`) ?? []
  }
  return paged.has(answerKey(conversation, fill)) ? [] : ids
}

/** The requests a row quotes, whoever it counts for: an interim reply, the one its turn began with. */
export const larkQuoted = (
  { conversation, fill }: Pick<JournalConnectorReplyRow, 'conversation'> & { fill: AnswerFill },
  ids: readonly string[]
): readonly string[] =>
  ids.some(isLocalDirectDeliveryId)
    ? (turns.get(`${conversation.externalId}\0${fill.turnStartedAt}`)?.slice(0, 1) ?? [])
    : ids

/** Whether a request was reworded in Orca while it waited, so its answer is not for its asker. */
export async function isRewordedRequest({
  sessionId,
  messageId
}: Pick<JournalConnectorReplyRow, 'sessionId' | 'messageId'>): Promise<boolean> {
  try {
    const reads = await getStructuredAgentSessionHost()?.journalReads(sessionId)
    const body = await reads?.submissionBody(messageId, { family: true })
    return body ? isRewordedMessage(body) : false
  } catch (error) {
    console.warn('[lark-bridge] could not read whether a request was reworded', error)
    return true
  }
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
