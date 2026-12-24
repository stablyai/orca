// Whose requests our own assistants' answers on Feishu/Lark were written for, so one that tags another
// of ours asks as that person. Kept in memory: after a restart an answer counts as its app's words.
import type {
  JournalConnectorReplyFill,
  JournalConnectorReplyRow
} from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConversationWatchListener } from '../external-conversations/external-conversation-events'
import type { Delivery } from '../external-conversations/external-conversation-types'
import { isLocalDirectDeliveryId } from '../external-conversations/local-connector-replies'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkInboundMessageEvent } from './lark-ws-events'

const MAX_KEPT = 500
const MAX_REQUESTS = 10
const WAIT_MS = 1_500

type AnswerFill = Pick<JournalConnectorReplyFill, 'answerDeliveryId' | 'turnStartedAt'>
type OwnAnswer = { appId: string; botName: string; requests: readonly string[] }
const answers = new Map<string, OwnAnswer>()
// Each turn's requests, its opener's first. SOMEONE: it may have others, so nobody is credited.
const SOMEONE = ''
const turns = new Map<string, Set<string>>()
// Each chat's running turn, by the last date it was told under.
const running = new Map<string, number>()
const paged = new Map<string, true>()
const sending = new Set<Promise<unknown>>()

function keep<V>(map: Map<string, V>, key: string, value: V): void {
  map.set(key, value)
  if (map.size > MAX_KEPT) {
    map.delete(map.keys().next().value!)
  }
}

const firstOf = (ids: ReadonlySet<string>) => ids.values().next().value
const listOf = (externalId: string) => turns.get(`${externalId}\0${running.get(externalId)}`)

/** Keeps whose requests each running turn answers: in the order told, never behind a card. */
export function noteLarkNews(event: Parameters<ConversationWatchListener>[0]): void {
  if (event.kind === 'snapshot') {
    for (const { conversation, turnId, answers } of event.conversations) {
      if (conversation.source === 'lark' && turnId !== null) {
        // As if it ran already: one this Orca never saw start may have requests nobody noted.
        running.set(conversation.externalId, turnId)
        noteStart(conversation.externalId, turnId, answers)
      }
    }
    return
  }
  const { source, externalId } = event.conversation
  if (event.kind === 'turn-started' && source === 'lark' && !event.adopted) {
    noteStart(externalId, event.at, event.answers ?? (event.deliveryId ? [event.deliveryId] : []))
  } else if (event.kind === 'turn-ended' && event.turnId === running.get(externalId)) {
    noteEnd(externalId, event.answers)
  }
}

function noteStart(externalId: string, at: number, requests: readonly string[] = []): void {
  const live = listOf(externalId)
  const known = [...turns].findLast(
    ([key, ids]) => key.startsWith(`${externalId}\0`) && firstOf(ids) === requests[0]
  )?.[1]
  // Another turn, though the end of the one before is not told yet.
  void (known !== live && live?.add(SOMEONE))
  // None for a turn that no message opened, such as one typed in Orca.
  if (requests.length > 0) {
    // Told again under another date, both dates have those that join it; an ended turn's stay its own.
    const ids = known && known === live ? known : new Set(known)
    requests.forEach((id) => ids.add(id))
    // The running turn has no list, so this may be that turn, with joined requests nobody noted.
    void (running.has(externalId) && !live && ids.add(SOMEONE))
    keep(turns, `${externalId}\0${at}`, ids)
  }
  running.set(externalId, at)
}

/** The running turn collects no more: `answers` are all it answered, if its own end told them. */
function noteEnd(externalId: string, answers: readonly string[] = []): void {
  const ids = listOf(externalId)
  running.delete(externalId)
  const whole = answers.some((id) => id === (ids && firstOf(ids)))
  ;(whole ? answers : [SOMEONE]).forEach((id) => ids?.add(id))
}

/** Signed out: what joins these chats' turns goes unheard from here on. */
export const forgetLarkTurns = (prefix: string): void =>
  [...running.keys()].filter((id) => id.startsWith(prefix)).forEach((id) => noteEnd(id))

/** A message on its way may join the running turn, and be read before Orca hears that it was taken. */
export function takeLarkRequest(externalId: string, id: string, sent: Promise<Delivery>): void {
  const ids = listOf(externalId)?.add(id)
  const lost = () => void ids?.delete(id)
  sent.then(({ outcome }) => (outcome === 'refused' ? lost() : listOf(externalId)?.add(id)), lost)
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
    const noted = turns.get(`${conversation.externalId}\0${fill.turnStartedAt}`)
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
