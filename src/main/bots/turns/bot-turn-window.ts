// How one turn's messages read: whom each acts for, by Orca's own records, and so whom the turn does.
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import {
  actsForOwner,
  distinctAskers,
  passedOn,
  whoAsked,
  OWNER_ACTS_FOR,
  type AutomationTriggeredBy,
  type BotRequestAsker,
  type DispatchAsker
} from '#shared/bots/access/bot-acts-for'
import type { AutomationRunMessage } from '#shared/automations/automation-run-message'
import { runActsFor } from '#shared/bots/chats/bot-home-of'
import type {
  BotActingTurn,
  BotActingTurnLookups,
  BotRequestActsFor,
  BotWakingPlace
} from '../access/bot-request-asker'
import { ownerTypedActsFor, requestTurnAskedBy } from '../access/bot-request-askers-of'
import { originOf, requestsOriginPlace } from '../requests/bot-request-origin-place'
import { requestTextOf } from '../requests/bot-request-text'
import { carriedAskersOf, stampedPerson } from '../access/bot-stamped-askers'
import { isRewordedMessage } from '../../native-chat/agent-session-wire/delivery/reworded-deliveries'
import {
  botMessageTypist,
  typedAtHostAsStamped,
  typedInOrcaAsStamped,
  typedInOrcaByOwner,
  typedOnAnotherDevice,
  type PersonSends
} from './bot-typed-in-orca'

const noName = (): null => null

type ItemReading =
  | { kind: 'asker'; askers: readonly BotRequestAsker[]; wokenAt?: BotWakingPlace | null }
  /** A person's own message or an automation's prompt: it acts for the conversation, except an
   *  automation's run (`run`), which acts for whom it was made for in whichever chat it lands. */
  | {
      kind: 'conversation'
      wokenAt?: BotWakingPlace | null
      triggeredBy?: AutomationTriggeredBy
      run?: Pick<AutomationRunMessage, 'home' | 'isFor'>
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

/** A chat app says who wrote: on a team, whoever can't be read there is somebody Orca doesn't know. */
const unreadSender = ({ onTeam }: BotActingTurnLookups): BotRequestAsker =>
  onTeam ? { kind: 'unknown', notOwner: true } : { kind: 'unknown' }

const carriedBy = (body: AgentJournalItemBody, lookups: BotActingTurnLookups): BotRequestAsker[] =>
  carriedAskersOf(body, lookups.conversationWorkspaceId).map((asker) =>
    asker.kind === 'unknown' ? unreadSender(lookups) : asker
  )

function readItem(body: AgentJournalItemBody, lookups: BotActingTurnLookups): ItemReading {
  if (body.kind !== 'message') {
    return { kind: 'agent' }
  }
  if (body.from) {
    const messageIds = botRequestIdsOf(body, lookups.requestIdsOf)
    return messageIds.length > 0 ? { kind: 'request', messageIds } : { kind: 'agent' }
  }
  if (body.askedBy?.length) {
    return { kind: 'asker', askers: body.askedBy }
  }
  if (body.asker) {
    const { asker, wokenAt } = stampedAsker(body.asker, lookups.conversationWorkspaceId)
    return { kind: 'asker', askers: [asker], wokenAt }
  }
  const wokenAt = body.memorySource
    ? (lookups.automationPlace?.(body.automationRun) ?? null)
    : undefined
  // A person's connector message whose asker didn't parse is someone Orca can't name, never the owner;
  // an event no one asked through acts for its conversation, like an automation's prompt.
  if (body.origin === 'connector' && !body.memorySource) {
    return { kind: 'asker', askers: [unreadSender(lookups)], ...(wokenAt ? { wokenAt } : {}) }
  }
  // A teammate typing in any chat of a shared agent (the owner's included) asks as themself.
  const typist = body.memorySource ? null : botMessageTypist(lookups.bot ?? null, body.typedBy)
  if (typist && typist !== 'owner') {
    return { kind: 'asker', askers: [typist] }
  }
  return {
    kind: 'conversation',
    ...(wokenAt !== undefined ? { wokenAt } : {}),
    ...(body.memorySource && body.triggeredBy ? { triggeredBy: body.triggeredBy } : {}),
    // Only Orca writes a run's record on a message; no client can send one.
    ...(body.automationRun ? { run: body.automationRun } : {})
  }
}

/** The typist `readItem` found among the people the agent is shared with; a connector's is no typist. */
function isSharedTeammate(reading: ItemReading): boolean {
  return (
    reading.kind === 'asker' &&
    reading.askers.length > 0 &&
    reading.askers.every((asker) => asker.kind === 'person' && asker.source === 'orca')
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

/** Whom an automation's run reads and starts work for; its posts stay whose it is (`runActsFor`). */
const runIsFor = (
  run: Pick<AutomationRunMessage, 'home' | 'isFor'>,
  lookups: BotActingTurnLookups
): readonly BotRequestAsker[] =>
  run.isFor ? [run.isFor] : runActsFor(run, lookups.personName ?? noName)

/** Whose turn an automation's run is: whom it was made for and whose Home it has, or the owner's. */
function runWriters(
  { home, isFor }: Pick<AutomationRunMessage, 'home' | 'isFor'>,
  lookups: BotActingTurnLookups
): readonly BotRequestAsker[] {
  if (!home) {
    return runIsFor({ isFor }, lookups)
  }
  const theirs = runActsFor({ home }, lookups.personName ?? noName)
  return isFor?.kind === 'person' ? [...theirs, isFor] : theirs
}

/** `BotActingTurn.isFor`, from the chat's record and the turn's opening message alone. */
function turnIsFor(
  readings: readonly { item: AgentJournalRenderItem; reading: ItemReading }[],
  lookups: BotActingTurnLookups
): Pick<BotActingTurn, 'isFor'> {
  // A worker's report that joins the turn asks for nobody.
  const asking = readings.filter(({ reading }) => reading.kind !== 'agent')
  const [opening] = asking
  if (!opening) {
    return {}
  }
  const teammates = readings.flatMap(({ item }) => teammatesIn(item, lookups))
  // The host's stamp is enough here: a message queued while a turn runs keeps it, not who sent it.
  if (asking.every(({ item }) => typedAtHostAsStamped(item))) {
    return { isFor: { people: [...OWNER_ACTS_FOR, ...teammates], asked: OWNER_ACTS_FOR } }
  }
  const { item, reading } = opening
  const { body } = item
  const typedBy = body.kind === 'message' ? body.typedBy : undefined
  const chat = lookups.conversationActsFor
  const run = reading.kind === 'conversation' ? reading.run : undefined
  const records =
    reading.kind === 'request' ? reading.messageIds.map((id) => lookups.botRequestActsFor(id)) : []
  const carried = carriedBy(body, lookups)
  const from: readonly BotRequestAsker[] =
    reading.kind === 'asker'
      ? reading.askers
      : reading.kind === 'request'
        ? records.flatMap(
            (record) =>
              [record?.isFor, record?.askedBy, record?.askers].find((list) => list?.length) ?? []
          )
        : run
          ? runIsFor(run, lookups)
          : body.kind === 'message' && body.memorySource
            ? chat
            : typedOnAnotherDevice(item)
              ? [{ kind: 'unknown' }]
              : OWNER_ACTS_FOR
  const unnamed = (asker: BotRequestAsker) => asker.kind === 'unknown'
  // A chat app's message without its sender, another account's device, or a request Orca can't read.
  const notOwner =
    carried.some(unnamed) ||
    (reading.kind === 'asker' && reading.askers.some(unnamed)) ||
    (from.every(unnamed) && typedBy !== undefined && 'own' in typedBy && typedBy.own === false) ||
    records.some((record) => !record?.askers.length)
  // A person the connector named asks for themself, and an automation's run is for whom it was made,
  // in whichever chat either lands.
  const chatIsFor = run || reading.kind === 'asker' || actsForOwner(chat) ? [] : chat
  return {
    isFor: {
      people: distinctAskers([...chatIsFor, ...from, ...carried, ...teammates]),
      asked: [...(reading.kind === 'request' ? whoAsked(from) : from), ...carried],
      ...(notOwner ? { notOwner: true as const } : {})
    }
  }
}

/** `BotActingTurn.reportFor` of a turn agent mail alone opened, or that Orca can't tell whom any of it is
 *  for. */
export function reportIsFor(
  window: readonly AgentJournalRenderItem[],
  lookups: BotActingTurnLookups
): Pick<BotActingTurn, 'reportFor' | 'nobodysMail'> {
  const workers = window
    .filter(({ body }) => body.kind === 'message')
    .flatMap(({ body }) => {
      const work = body.kind === 'message' ? body.from?.orchestration : undefined
      const task = work?.dispatchId ? (lookups.taskIsFor?.(work.dispatchId) ?? null) : null
      const mail = mailIdsOf(body)
      return mail.length > 0 ? mail.map((id) => lookups.workerMailIsFor?.(id) ?? task) : [task]
    })
  const known = workers.filter((people) => people !== null)
  const people = distinctAskers(known.flat())
  if (people.length === 0 || (known.length < workers.length && actsForOwner(people))) {
    return { nobodysMail: true }
  }
  // Mail nobody is known for, delivered together with someone else's, never makes it the owner's.
  const others = people.some((one) =>
    one.kind === 'person' ? one.role !== 'owner' : one.kind === 'unknown' && one.notOwner
  )
  const beside = { kind: 'unknown', notOwner: true } as const
  return { reportFor: known.length < workers.length && others ? [...people, beside] : people }
}

/** If anything delivered in a turn comes from a teammate, the turn does not act for the owner alone:
 *  the people a message's mail adds to it. A request says itself whom it is for, and one that joins
 *  leaves the opener's own work as it was. */
export function teammatesIn(
  { body }: AgentJournalRenderItem,
  lookups: BotActingTurnLookups
): BotRequestAsker[] {
  return mailIdsOf(body)
    .filter((id) => lookups.requestIdsOf(id).length === 0)
    .flatMap((id) => lookups.workerMailIsFor?.(id) ?? [])
    .filter((one) => !actsForOwner([one]))
}

/** Neither mail nor an automation's prompt; who the person is, `turnWriters` says. */
export const isPersonsMessage = ({ body }: AgentJournalRenderItem): boolean =>
  body.kind === 'message' && !(body.from ?? body.automationRun ?? body.memorySource)

/** Whose another bot's request is. An automation asks as whose it is, so whom the work was started for
 *  is read too; older requests don't say. */
function requestWriters(record: BotRequestActsFor | null): readonly BotRequestAsker[] | undefined {
  const asked = record?.askedBy ?? record?.askers
  const startedFor = (record?.isFor ?? []).filter((one) =>
    one.kind === 'person' ? one.asked : one.kind === 'unknown' && one.notOwner
  )
  if (!asked || startedFor.length === 0) {
    return asked
  }
  return actsForOwner(asked)
    ? startedFor
    : distinctAskers([...asked, ...startedFor.filter(({ kind }) => kind === 'person')])
}

/** Whose these messages of a turn are (`BotActingTurn.wrote`), each on its own word: the chat they are
 *  in names nobody. The one place that says so. */
export function turnWriters(
  window: readonly AgentJournalRenderItem[],
  lookups: BotActingTurnLookups
): readonly DispatchAsker[] {
  const nobodyKnown: readonly BotRequestAsker[] = [{ kind: 'unknown' }]
  const writers = (item: AgentJournalRenderItem): readonly BotRequestAsker[] => {
    const { body } = item
    const reading = readItem(body, lookups)
    switch (reading.kind) {
      case 'asker':
        return reading.askers
      case 'request':
        // Another assistant wrote it, for whoever asked there.
        return reading.messageIds.flatMap((id) =>
          passedOn(requestWriters(lookups.botRequestActsFor(id)) ?? nobodyKnown)
        )
      case 'agent':
        return reportIsFor([item], lookups).reportFor ?? nobodyKnown
      case 'conversation':
        return reading.run
          ? runWriters(reading.run, lookups)
          : body.kind === 'message' &&
              !body.memorySource &&
              botMessageTypist(null, body.typedBy) === 'owner'
            ? OWNER_ACTS_FOR
            : nobodyKnown
    }
  }
  return window.flatMap((item) => [
    // Whoever reworded another's request is not the only one behind it.
    ...writers(item).map((by) =>
      item.body.kind === 'message' && isRewordedMessage(item.body)
        ? { ...by, withOthers: true as const }
        : by
    ),
    ...(readItem(item.body, lookups).kind === 'request' ? teammatesIn(item, lookups) : []),
    ...carriedBy(item.body, lookups)
  ])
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
  const carried = window.flatMap((item) => [
    ...carriedBy(item.body, lookups),
    ...teammatesIn(item, lookups)
  ])
  const fromOtherDevices = readings.filter(({ item }) => typedOnAnotherDevice(item))
  const typedByAnother = fromOtherDevices.length > 0
  const typedByUnnamed = fromOtherDevices.some(({ reading }) => !isSharedTeammate(reading))
  const requestIds = readings.flatMap((entry) =>
    entry.reading.kind === 'request' ? entry.reading.messageIds : []
  )
  const isFor = turnIsFor(readings, lookups)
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
      entry.reading.kind === 'asker' ? entry.reading.askers : []
    )
    // A teammate's automation run steered into it acts for them too; the owner's adds no one narrower.
    const teammateRuns = readings.flatMap((entry) =>
      entry.reading.kind === 'conversation' && entry.reading.run?.home
        ? runActsFor(entry.reading.run, lookups.personName ?? noName)
        : []
    )
    return {
      rootItemId: first.item.itemId,
      askers: distinctAskers([
        ...lookups.conversationActsFor,
        ...fromRequests,
        ...stamped,
        ...teammateRuns,
        ...carried
      ]),
      askedBy: requestTurnAskedBy(records, window, sends, typedByAnother),
      ...isFor,
      // A person's message that joined the request counts as theirs.
      ...(carried.length + stamped.length > 0 ? { carried: [...carried, ...stamped] } : {}),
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
    const stamped = openers.flatMap((entry): readonly BotRequestAsker[] =>
      entry.reading.kind === 'asker' ? entry.reading.askers : []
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
    const typedByPerson = index === 0 && window.every(typedInOrcaAsStamped)
    // An unstamped message is the owner's own; a paired device Orca can't place as the owner asked
    // as someone it can't name.
    const askedBy = openers.flatMap((entry): readonly BotRequestAsker[] =>
      entry.reading.kind === 'asker'
        ? entry.reading.askers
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
      ...isFor,
      ...(carried.length > 0 ? { carried } : {}),
      request: requestTextOf(opener.item.body),
      actingOnRequestId: null,
      requestIds: [],
      wokenAt: opener.reading.wokenAt ?? null,
      ...(index === 0 ? originOf(openers.map((entry) => entry.reading.wokenAt ?? undefined)) : {}),
      ...(typedByOwner ? { typedByOwner: true as const } : {}),
      ...(typedByPerson ? { typedByPerson: true as const } : {}),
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
