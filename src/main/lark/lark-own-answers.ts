// Whose requests our own assistants' answers on Feishu/Lark were written for, so one that tags another
// of ours asks as that person. Kept in memory: after a restart an answer counts as its app's words.
import { isLocalDirectDeliveryId } from '../external-conversations/local-connector-replies'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkInboundMessageEvent } from './lark-ws-events'

const MAX_KEPT = 500
const MAX_REQUESTS = 10
const WAIT_MS = 1_500

type OwnAnswer = { appId: string; botName: string; requests: readonly string[] }
const answers = new Map<string, OwnAnswer>()
const turns = new Map<string, readonly string[]>()
const sending = new Set<Promise<unknown>>()

function keep<V>(map: Map<string, V>, key: string, value: V): void {
  map.set(key, value)
  if (map.size > MAX_KEPT) {
    map.delete(map.keys().next().value!)
  }
}

/** Keeps the requests a starting turn answers, more of which may join it, for its interim replies. */
export function noteLarkTurn(
  externalId: string,
  turn: { at: number; deliveryId?: string },
  slots?: readonly { deliveryIds: readonly string[] }[]
): void {
  // None for a turn that no message opened, such as one typed in Orca.
  const slot = slots?.find(({ deliveryIds }) => deliveryIds.includes(turn.deliveryId ?? ''))
  if (slot) {
    keep(turns, `${externalId}\0${turn.at}`, slot.deliveryIds)
  }
}

/** Whose requests a row answers: an interim reply's id is Orca's own, so those of its turn. */
export const larkRequests = (externalId: string, ids: readonly string[], turnId?: number) =>
  ids.some(isLocalDirectDeliveryId) ? (turns.get(`${externalId}\0${turnId}`) ?? []) : ids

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
