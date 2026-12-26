// How one turn's messages read: whom each acts for, by Orca's own records, and so whom the turn does.
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  distinctAskers,
  OWNER_ACTS_FOR,
  type AutomationTriggeredBy,
  type BotRequestAsker
} from '../../../shared/bots/access/bot-acts-for'
import { runActsFor } from '../../../shared/bots/chats/bot-home-of'
import { isBotItemMailSource } from '#shared/bots/items/bot-item-owner'
import type { ConnectorMessageAsker } from '#shared/connector-message-asker'
import type {
  BotActingTurn,
  BotActingTurnLookups,
  BotWakingPlace
} from '../access/bot-request-asker'
import { ownerTypedActsFor, requestTurnAskedBy } from '../access/bot-request-askers-of'
import { originOf, requestsOriginPlace } from '../requests/bot-request-origin-place'
import { requestTextOf } from '../requests/bot-request-text'
import { carriedAskersOf, stampedPerson } from '../access/bot-stamped-askers'
import {
  botMessageTypist,
  typedInOrcaByOwner,
  typedOnAnotherDevice,
  type PersonSends
} from './bot-typed-in-orca'

const noName = (): null => null

type ItemReading =
  | { kind: 'asker'; asker: BotRequestAsker; wokenAt?: BotWakingPlace | null }
  /** A person's own message or an automation's prompt: it acts for the conversation, except an
   *  automation's run (`run`), which acts for whom it was made for in whichever chat it lands. */
  | {
      kind: 'conversation'
      wokenAt?: BotWakingPlace | null
      triggeredBy?: AutomationTriggeredBy
      run?: { home?: string }
    }
  | { kind: 'request'; messageIds: string[] }
  | { kind: 'agent' }

/** The mail a message delivered, by id; none for any other message. */
export function mailIdsOf(body: AgentJournalItemBody): string[] {
  const mail = body.kind === 'message' ? body.from?.orchestration : undefined
  return mail?.message === 'mail-notice' ? mail.messages.map((message) => message.messageId) : []
}

/** The bot requests a message's mail stands for. */
export const botRequestIdsOf = (
  body: AgentJournalItemBody,
  requestIdsOf: BotActingTurnLookups['requestIdsOf']
): string[] => mailIdsOf(body).flatMap((messageId) => requestIdsOf(messageId))

function readItem(body: AgentJournalItemBody, lookups: BotActingTurnLookups): ItemReading {
  if (body.kind !== 'message') {
    return { kind: 'agent' }
  }
  if (body.from) {
    const messageIds = botRequestIdsOf(body, lookups.requestIdsOf)
    return messageIds.length > 0 ? { kind: 'request', messageIds } : { kind: 'agent' }
  }
  if (body.asker) {
    return { kind: 'asker', ...stampedAsker(body.asker, lookups.conversationWorkspaceId) }
  }
  const wokenAt = body.memorySource
    ? (lookups.automationPlace?.(body.automationRun) ?? null)
    : undefined
  // A person's connector message whose asker didn't parse is someone Orca can't name, never the owner;
  // an event no one asked through acts for its conversation, like an automation's prompt.
  if (body.origin === 'connector' && !body.memorySource) {
    return { kind: 'asker', asker: { kind: 'unknown' }, ...(wokenAt ? { wokenAt } : {}) }
  }
  // A teammate typing in any chat of a shared agent (the owner's included) asks as themself.
  const typist =
    body.memorySource || !lookups.bot?.shares?.length
      ? null
      : botMessageTypist(lookups.bot, body.typedBy)
  if (typist && typist !== 'owner') {
    return { kind: 'asker', asker: typist }
  }
  return {
    kind: 'conversation',
    ...(wokenAt !== undefined ? { wokenAt } : {}),
    ...(body.memorySource && body.triggeredBy ? { triggeredBy: body.triggeredBy } : {}),
    // Only Orca writes a run's record on a message; no client can send one.
    ...(body.automationRun
      ? { run: body.automationRun.home ? { home: body.automationRun.home } : {} }
      : {})
  }
}

/** The typist `readItem` found among the people the agent is shared with; a connector's is no typist. */
function isSharedTeammate(reading: ItemReading): boolean {
  return (
    reading.kind === 'asker' && reading.asker.kind === 'person' && reading.asker.source === 'orca'
  )
}

function stampedAsker(
  asker: NonNullable<Extract<AgentJournalItemBody, { kind: 'message' }>['asker']>,
  workspaceId: string | null
): { asker: BotRequestAsker; wokenAt: BotWakingPlace } {
  return {
    asker: stampedPerson(asker, workspaceId),
    wokenAt: {
      source: asker.source,
      placeId: asker.place.id,
      ...(asker.url ? { url: asker.url } : {}),
      ...(asker.messageRef ? { messageRef: asker.messageRef } : {})
    }
  }
}

const UNKNOWN_SENDER: BotRequestAsker = { kind: 'unknown' }

/** Who sent one message and those it carried; `prompt` when it is an automation's, which no one sent. */
function messageSentBy(
  { item, reading }: { item: AgentJournalRenderItem; reading: ItemReading },
  own: (asker: ConnectorMessageAsker | null | undefined) => BotRequestAsker,
  sends: PersonSends
): { senders: BotRequestAsker[]; prompt?: true } {
  const body = item.body.kind === 'message' ? item.body : null
  const carried = (body?.carriedAskers ?? []).map(own)
  if (reading.kind === 'agent') {
    // A person's item comment comes as mail from no session.
    return { senders: isBotItemMailSource(body?.from) ? [UNKNOWN_SENDER, ...carried] : carried }
  }
  if (reading.kind === 'asker') {
    return { senders: [body?.asker ? own(body.asker) : reading.asker, ...carried] }
  }
  if (reading.kind === 'conversation' && (body?.memorySource || body?.automationRun)) {
    return { senders: carried, prompt: true }
  }
  // Another bot's request records whom its turn acted for, not who sent it.
  const sender =
    reading.kind === 'conversation' && typedInOrcaByOwner(item, sends)
      ? OWNER_ACTS_FOR[0]!
      : UNKNOWN_SENDER
  return { senders: [sender, ...carried] }
}

/** Who sent each of a turn's messages, by Orca's stamps alone: anything it can't name is unknown,
 *  never the owner or whom the conversation acts for. Worker mail sends for no one, and a turn only
 *  automations' prompts opened names no one. */
function turnSentBy(
  readings: readonly { item: AgentJournalRenderItem; reading: ItemReading }[],
  workspaceId: string | null,
  sends: PersonSends
): BotRequestAsker[] {
  // Words another Orca bot wrote for them, or another app's, are no person's own.
  const own = (asker: ConnectorMessageAsker | null | undefined): BotRequestAsker =>
    asker && !asker.via && !asker.app ? stampedPerson(asker, workspaceId) : UNKNOWN_SENDER
  const messages = readings.map((entry) => messageSentBy(entry, own, sends))
  if (!messages.some(({ senders }) => senders.length > 0)) {
    return []
  }
  // Beside someone's message, a prompt's words are still no one Orca can name.
  return distinctAskers(
    messages.flatMap(({ senders, prompt }) => (prompt ? [UNKNOWN_SENDER, ...senders] : senders))
  )
}

/** One turn's messages with `sends` over their submissions; `index` 0 is the newest turn. Null when
 *  no message in it opened a turn, such as a turn only a worker's report woke. */
export function readTurnWindow(
  window: readonly AgentJournalRenderItem[],
  index: number,
  lookups: BotActingTurnLookups,
  sends: PersonSends
): BotActingTurn | null {
  const readings = window.map((item) => ({ item, reading: readItem(item.body, lookups) }))
  const carried = window.flatMap((item) =>
    carriedAskersOf(item.body, lookups.conversationWorkspaceId)
  )
  const fromOtherDevices = readings.filter(({ item }) => typedOnAnotherDevice(item))
  const typedByAnother = fromOtherDevices.length > 0
  const typedByUnnamed = fromOtherDevices.some(({ reading }) => !isSharedTeammate(reading))
  const requestIds = readings.flatMap((entry) =>
    entry.reading.kind === 'request' ? entry.reading.messageIds : []
  )
  const first = readings.find((entry) => entry.reading.kind === 'request')
  if (first) {
    // The people each request was for, from Orca's records, never the sending bot's text; with the
    // conversation's and anyone stamped in the same turn, so a mixed turn is held to the least trusted.
    const records = requestIds.map((messageId) => lookups.botRequestActsFor(messageId))
    const origin = records.find((record) => record?.origin)?.origin
    const originPlace = requestsOriginPlace(
      records.filter((record) => !record?.wantsNothing).map((record) => record?.originPlace),
      index > 0 ||
        readings.some(
          (entry) => entry.reading.kind === 'asker' || entry.reading.kind === 'conversation'
        )
    )
    const fromRequests = records.flatMap((record): BotRequestAsker[] =>
      record && record.askers.length > 0 ? record.askers : [{ kind: 'unknown' }]
    )
    const stamped = readings.flatMap((entry) =>
      entry.reading.kind === 'asker' ? [entry.reading.asker] : []
    )
    // A teammate's automation run steered into it acts for them too; the owner's adds no one narrower.
    const teammateRuns = readings.flatMap((entry) =>
      entry.reading.kind === 'conversation' && entry.reading.run?.home
        ? runActsFor(entry.reading.run, lookups.personName ?? noName)
        : []
    )
    return {
      rootItemId: first.item.itemId,
      sentBy: turnSentBy(readings, lookups.conversationWorkspaceId, sends),
      askers: distinctAskers([
        ...lookups.conversationActsFor,
        ...fromRequests,
        ...stamped,
        ...teammateRuns,
        ...carried
      ]),
      askedBy: requestTurnAskedBy(records, window, sends, typedByAnother),
      request: null,
      actingOnRequestId: requestIds[0] ?? null,
      requestIds,
      wokenAt: null,
      ...(typedByAnother ? { typedByAnother: true as const } : {}),
      ...(typedByUnnamed ? { typedByUnnamed: true as const } : {}),
      ...(index > 0 ? { readBack: true as const } : {}),
      ...(origin ? { origin } : {}),
      ...(originPlace ? { originPlace } : {})
    }
  }
  const openers = readings.flatMap((entry) =>
    entry.reading.kind === 'asker' || entry.reading.kind === 'conversation'
      ? [{ item: entry.item, reading: entry.reading }]
      : []
  )
  const opener = openers[0]
  if (opener) {
    const stamped = openers.flatMap((entry): BotRequestAsker[] =>
      entry.reading.kind === 'asker' ? [entry.reading.asker] : []
    )
    // An event's automation prompt acts for the automation's creator; the event itself is content.
    const [origin] = openers.flatMap((entry) =>
      entry.reading.kind === 'conversation' && entry.reading.triggeredBy
        ? [entry.reading.triggeredBy]
        : []
    )
    // Each opener for its own people: an automation's run for whom it was made for, wherever it
    // lands; an older run's prompt or a person's message for whom the conversation acts.
    const personName = lookups.personName ?? noName
    const conversational = openers.flatMap((entry): readonly BotRequestAsker[] =>
      entry.reading.kind !== 'conversation'
        ? []
        : entry.reading.run
          ? runActsFor(entry.reading.run, personName)
          : lookups.conversationActsFor
    )
    const sentByAgentCli = openers.some(
      ({ item: { body } }) => body.kind === 'message' && body.typedBy?.by === 'agent'
    )
    const ran = openers.some((entry) => entry.reading.kind === 'conversation' && entry.reading.run)
    // Only the newest turn: one a worker's report reads back to is not the turn now running.
    const typedByOwner = index === 0 && window.every((item) => typedInOrcaByOwner(item, sends))
    // An unstamped message is the owner's own; a paired device Orca can't place as the owner asked
    // as someone it can't name.
    const askedBy = openers.flatMap((entry): readonly BotRequestAsker[] =>
      entry.reading.kind === 'asker'
        ? [entry.reading.asker]
        : entry.reading.kind === 'conversation' && entry.reading.run
          ? runActsFor(entry.reading.run, personName)
          : entry.item.body.kind === 'message' && entry.item.body.memorySource
            ? lookups.conversationActsFor
            : typedOnAnotherDevice(entry.item)
              ? [{ kind: 'unknown' }]
              : OWNER_ACTS_FOR
    )
    return {
      rootItemId: opener.item.itemId,
      sentBy: turnSentBy(readings, lookups.conversationWorkspaceId, sends),
      // Every opener's people at once, so a mixed turn is held to the least trusted.
      askers: distinctAskers([
        ...(typedByOwner
          ? ownerTypedActsFor(lookups.conversationActsFor)
          : conversational.length > 0
            ? conversational
            : lookups.conversationActsFor),
        ...stamped,
        ...carried
      ]),
      askedBy: distinctAskers(askedBy),
      request: requestTextOf(opener.item.body),
      actingOnRequestId: null,
      requestIds: [],
      wokenAt: opener.reading.wokenAt ?? null,
      ...(index === 0 ? originOf(openers.map((entry) => entry.reading.wokenAt ?? undefined)) : {}),
      ...(typedByOwner ? { typedByOwner: true as const } : {}),
      ...(typedByAnother ? { typedByAnother: true as const } : {}),
      ...(typedByUnnamed ? { typedByUnnamed: true as const } : {}),
      ...(sentByAgentCli ? { sentByAgentCli: true as const } : {}),
      ...(ran ? { automationRun: true as const } : {}),
      ...(index > 0 ? { readBack: true as const } : {}),
      ...(opener.reading.kind === 'conversation' && opener.reading.triggeredBy
        ? { triggeredBy: opener.reading.triggeredBy }
        : {}),
      ...(origin ? { origin } : {})
    }
  }
  return null
}
