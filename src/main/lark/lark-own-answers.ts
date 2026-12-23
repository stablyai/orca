// Whose requests our own assistants' answers on Feishu/Lark were written for, so one that tags another
// of ours asks as that person. Kept in memory: after a restart an answer counts as its app's words.
import type {
  JournalConnectorReplyFill,
  JournalConnectorReplyRow
} from '../../shared/agent-session/journal/journal-connector-reply'
import { isLocalDirectDeliveryId } from '../external-conversations/local-connector-replies'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkInboundMessageEvent } from './lark-ws-events'

const MAX_KEPT = 500
const MAX_REQUESTS = 10
const WAIT_MS = 1_500

// Stands for requests a turn may have beyond those noted, so nobody is credited.
const SOMEONE = ''

type AnswerFill = Pick<JournalConnectorReplyFill, 'answerDeliveryId' | 'turnStartedAt'>
type OwnAnswer = { appId: string; botName: string; requests: readonly string[] }
const answers = new Map<string, OwnAnswer>()
// Each turn's requests, its opener's first.
const turns = new Map<string, Set<string>>()
const paged = new Map<string, true>()
const sending = new Set<Promise<unknown>>()

function keep<V>(map: Map<string, V>, key: string, value: V): void {
  map.set(key, value)
  if (map.size > MAX_KEPT) {
    map.delete(map.keys().next().value!)
  }
}

const firstOf = (ids: ReadonlySet<string>) => ids.values().next().value

const turnKey = (externalId: string, at: number | undefined) => `${externalId}\0${at}`

/**
 * Keeps the requests a starting turn answers, more of which may join it, for its interim replies.
 * `running` is the date of the turn that ran until now: this one told again, or one whose end is
 * not told yet.
 */
export function noteLarkTurn(
  externalId: string,
  at: number,
  requests: readonly string[],
  running?: number
): void {
  const live = turns.get(turnKey(externalId, running))
  const known = [...turns].findLast(
    ([key, ids]) => key.startsWith(`${externalId}\0`) && firstOf(ids) === requests[0]
  )?.[1]
  if (known !== live) {
    live?.add(SOMEONE)
  }
  // None for a turn that no message opened, such as one typed in Orca.
  if (requests.length > 0) {
    // Told again under another date, both dates have those that join it; an ended turn's stay its own.
    const ids = known && known === live ? known : new Set(known)
    requests.forEach((id) => ids.add(id))
    // The running turn has no list, so this may be that turn, with joined requests nobody noted.
    void (running !== undefined && !live && ids.add(SOMEONE))
    keep(turns, turnKey(externalId, at), ids)
  }
}

/** A message the chat took may join the running turn, whose words are then no one person's alone. */
export const noteLarkRequest = (externalId: string, running: number | undefined, id: string) =>
  void turns.get(turnKey(externalId, running))?.add(id)

/** The running turn collects no more: `answers` are all it answered, if its own end told them. */
export function endLarkTurn(externalId: string, at: number, answers: readonly string[] = []): void {
  const ids = turns.get(turnKey(externalId, at))
  const whole = answers.some((id) => id === (ids && firstOf(ids)))
  ;(whole ? answers : [SOMEONE]).forEach((id) => ids?.add(id))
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
    const noted = turns.get(turnKey(conversation.externalId, fill.turnStartedAt))
    return noted && !noted.has(SOMEONE) ? [...noted] : []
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
