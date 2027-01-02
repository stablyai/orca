// Each listed host's last bot list, held apart from bot-catalog so store code can read it without importing the store.
import { askSet, publishAttention } from './bot-catalog-attention'
import type { Bot } from '../../../shared/bot-types'
import { botHasSyncedConnector } from '../../../shared/bots/connectors/bot-synced-connector'
import type { BotListWait, BotListWaits } from '../../../shared/bots/automations/bot-list-waits'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { botHostKey } from '#shared/bots/hosts/bot-host-key'
import type { BotRef } from './bot-hosts'
import { keepBotHostList } from './bot-host-kept-lists'
import { reuseEqualJson } from '../../../shared/reuse-equal-json'
import {
  BOT_WORK_TOPICS,
  type BotWorkIntro,
  type BotWorkTopic
} from '#shared/bots/settings/bot-work-intro'
import type { BotUpdateParams } from '#shared/rpc-contract/bots-params'
import type { BotNeedsYouCounts } from '../../../shared/bots/core/bot-change-scope'
import {
  botHostEntryFacts,
  emptyBotHostEntry,
  sameBotHostEntryFacts,
  stampBotHostEntries,
  startingBotHostEntry,
  takeBotHostNeedsYou,
  type BotHostConnectorStatus,
  type BotHostEntry,
  type BotHostState
} from './bot-catalog-host-entry'
import { createListenerSet } from '../../../shared/collections/listener-set'

export type { BotHostConnectorStatus, BotHostState }

const NO_WAITS: readonly BotListWait[] = []
const listeners = createListenerSet()

// This computer, then each paired server that lists bots, in the server catalog's order.
const hosts = new Map<ExecutionHostId, BotHostEntry>([
  [LOCAL_EXECUTION_HOST_ID, emptyBotHostEntry('live')]
])
let hostIds: readonly ExecutionHostId[] = [...hosts.keys()]
let liveHostIds: readonly ExecutionHostId[] = hostIds
let flattened: readonly Bot[] = []
let roster = flattened
let hasSyncedBot: boolean | undefined
// Paired servers whose Orca is too old to list bots, for the sidebar's update line.
let updateNeeded: readonly ExecutionHostId[] = []
let listingHydrated = false

export const isBotHostListingHydrated = (): boolean => listingHydrated

function entryOf(hostId: ExecutionHostId): BotHostEntry | undefined {
  return hosts.get(hostId)
}

function reflatten(): void {
  hasSyncedBot = undefined
  // One host hands out its own list, so a read never allocates and React sees a stable value.
  flattened =
    hostIds.length === 1
      ? (entryOf(hostIds[0])?.bots ?? [])
      : hostIds.flatMap((id) => entryOf(id)?.bots ?? [])
  // Keep readBots changing for consumers that also read host activity.
  if (
    hostIds.length <= 1 ||
    roster.length !== flattened.length ||
    roster.some((bot, i) => bot !== flattened[i])
  ) {
    roster = flattened
  }
}

/** A bot a host answered with, stamped with that host, as its listing would. */
export function stampBotHost(hostId: ExecutionHostId, bot: Bot): Bot {
  return stampBotHostEntries(hostId, [bot])[0]
}

/** An edit's optimistic list leaves the host's answer as it was. Unlisted hosts are ignored. */
export function publishBots(
  next: readonly Bot[],
  answer?: {
    threadReplies: boolean
    webhooks: boolean | undefined
    teamsEvents?: boolean
    waits?: BotListWaits
    pairedServerAskBotIds?: readonly string[]
    needsYou?: Readonly<Record<string, number>>
    needsYouOthersLast?: Readonly<Record<string, number>>
    needsYouAt?: number
    needsYouStaleInMs?: number
    connectorNeedsSignIn?: boolean
    connectorStatus?: BotHostConnectorStatus
    workIntro?: BotWorkIntro
  },
  hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
): void {
  const entry = entryOf(hostId)
  if (!entry) {
    return
  }
  const before = botHostEntryFacts(entry)
  const { needsYou, pairedServerAskBotIds } = entry
  // An unchanged bot keeps its object, so a row of one bot never re-renders for another's change.
  entry.bots = reuseEqualJson(entry.bots, stampBotHostEntries(hostId, next))
  if (answer) {
    entry.confirmed = entry.bots
    entry.listed = 'read'
    entry.firstReadEnded = true
    entry.threadReplies = answer.threadReplies
    entry.webhooks = answer.webhooks
    entry.teamsEvents = answer.teamsEvents
    entry.waits = reuseEqualJson(entry.waits, answer.waits ?? {})
    entry.pairedServerAskBotIds = reuseEqualJson(
      entry.pairedServerAskBotIds,
      answer.pairedServerAskBotIds ?? []
    )
    if (!answer.needsYou) {
      // An older host never counts; this host counted before, so its count failed: keep the last.
      if (entry.needsYouAt === undefined) {
        takeBotHostNeedsYou(entry, undefined)
      }
    } else {
      takeBotHostNeedsYou(entry, {
        counts: answer.needsYou,
        othersLast: answer.needsYouOthersLast,
        // An older host doesn't say when it counted: its answer stands.
        at: answer.needsYouAt ?? -Infinity,
        ...(answer.needsYouStaleInMs !== undefined ? { staleInMs: answer.needsYouStaleInMs } : {})
      })
    }
    entry.connectorNeedsSignIn = answer.connectorNeedsSignIn === true
    entry.connectorStatus = answer.connectorStatus
    entry.workIntro = reuseEqualJson(entry.workIntro, answer.workIntro)
  }
  // An answer that changes nothing tells no one: every bot reader (sidebar, tab rows, Cmd+J, open
  // chats) would otherwise render again on each host notice.
  if (sameBotHostEntryFacts(before, botHostEntryFacts(entry))) {
    return
  }
  if (answer && hostId !== LOCAL_EXECUTION_HOST_ID) {
    keepBotHostList(hostId, {
      bots: entry.bots,
      threadReplies: entry.threadReplies,
      webhooks: entry.webhooks,
      connectorNeedsSignIn: entry.connectorNeedsSignIn,
      connectorStatus: entry.connectorStatus,
      waits: entry.waits
    })
  }
  reflatten()
  publishAttention(hostId, entry, needsYou, pairedServerAskBotIds)
  listeners.notify()
}

/** Keeps a bot its host just made, until a list read has it. */
export function confirmNewBot(hostId: ExecutionHostId, bot: Bot): void {
  const entry = entryOf(hostId)
  if (entry && !entry.confirmed.some(({ id }) => id === bot.id)) {
    entry.confirmed = [...entry.confirmed, bot]
  }
}

/** Keeps what a call just changed on the host. Only its own `fields`: answers can land out of order. */
export function confirmBotFields(
  { hostId, id }: BotRef,
  answer: Bot,
  fields: readonly (keyof Bot)[]
): void {
  const entry = entryOf(hostId)
  if (entry) {
    entry.confirmed = withBotFields(entry.confirmed, id, answer, fields)
  }
}

type BotEdit = { readonly bot: BotRef; fields: readonly (keyof Bot)[] }
let editsOut: readonly BotEdit[] = []

/** Edits of one bot end in any order; for each field the newest saved one counts. */
export function beginBotEdit(bot: BotRef, fields: BotEdit['fields']) {
  const edit: BotEdit = { bot, fields }
  const sameBot = (other: BotEdit) => other.bot.id === bot.id && other.bot.hostId === bot.hostId
  editsOut = [...editsOut, edit]
  return {
    saved: (answer: Bot): void => {
      for (const older of editsOut.slice(0, editsOut.indexOf(edit)).filter(sameBot)) {
        older.fields = older.fields.filter((field) => !edit.fields.includes(field))
      }
      confirmBotFields(bot, answer, edit.fields)
    },
    end: (): void => {
      const newer = editsOut.slice(editsOut.indexOf(edit) + 1).filter(sameBot)
      editsOut = editsOut.filter((other) => other !== edit)
      const shown = edit.fields.filter((field) => !newer.some((e) => e.fields.includes(field)))
      showConfirmedBotFields(bot, shown)
    }
  }
}

/** Shows `fields` of the bot as its host last confirmed them. */
function showConfirmedBotFields({ hostId, id }: BotRef, fields: readonly (keyof Bot)[]): void {
  const confirmed = entryOf(hostId)?.confirmed.find((bot) => bot.id === id)
  if (confirmed) {
    publishBots(withBotFields(readHostBots(hostId), id, confirmed, fields), undefined, hostId)
  }
}

function withBotFields(
  bots: readonly Bot[],
  id: string,
  from: Bot,
  fields: readonly (keyof Bot)[]
): readonly Bot[] {
  const taken = Object.fromEntries(fields.map((field) => [field, from[field]]))
  return bots.map((bot) => (bot.id === id ? { ...bot, ...taken } : bot))
}

let workSaves: ReadonlySet<string> = new Set()

export const botWorkSaveKey = (bot: BotRef, topic: BotWorkTopic | 'project'): string =>
  `${botHostKey(bot.hostId, bot.id)} ${topic}`

/** The work choices whose shown answer isn't saved yet, by `botWorkSaveKey`; a new set per change. */
export const readBotWorkSaves = (): ReadonlySet<string> => workSaves

export function markBotWorkSaves(
  bot: BotRef,
  updates: BotUpdateParams['updates'],
  saving: boolean
): void {
  const keys = BOT_WORK_TOPICS.filter((topic) => updates[topic] !== undefined).map((topic) =>
    botWorkSaveKey(bot, topic)
  )
  if (updates.projectId !== undefined || updates.projectSecretGrants !== undefined) {
    keys.push(botWorkSaveKey(bot, 'project'))
  }
  if (keys.length > 0) {
    const others = [...workSaves].filter((key) => !keys.includes(key))
    workSaves = new Set(saving ? [...others, ...keys] : others)
    listeners.notify()
  }
}

/** An items notice's counts: the host's bots' Needs you counts change without a list read. */
export function publishBotNeedsYou(hostId: ExecutionHostId, needsYou: BotNeedsYouCounts): void {
  const entry = entryOf(hostId)
  if (!entry) {
    return
  }
  const before = entry.needsYou
  takeBotHostNeedsYou(entry, needsYou)
  if (entry.needsYou !== before) {
    publishAttention(hostId, entry, before, entry.pairedServerAskBotIds)
    listeners.notify()
  }
}

/** When (this clock) the host's next counted Needs you item goes stale; undefined for none. */
export function readBotNeedsYouStaleAt(hostId: ExecutionHostId): number | undefined {
  return entryOf(hostId)?.needsYouStaleAt
}

export type BotHostListing = {
  /** Listed hosts in sidebar order, each live or offline; a shared agent's with its share's row. */
  hosts: readonly { hostId: ExecutionHostId; state: BotHostState; placeholder?: Bot }[]
  updateNeeded: readonly ExecutionHostId[]
}

/**
 * Sets which hosts list bots. A new host starts from its kept last read, or unread; a dropped one
 * takes its bots with it.
 * Returns the hosts that just became live, which need a read. Nothing changes, nothing is told.
 * `beforePublish` sees those hosts before any listener is told they are live.
 */
export function setBotHostListing(
  next: BotHostListing,
  beforePublish?: (becameLive: readonly ExecutionHostId[]) => void,
  hydrated = false
): ExecutionHostId[] {
  const nextIds = next.hosts.map((host) => host.hostId)
  let changed =
    hydrated !== listingHydrated ||
    nextIds.length !== hostIds.length ||
    nextIds.some((id, index) => id !== hostIds[index]) ||
    next.updateNeeded.length !== updateNeeded.length ||
    next.updateNeeded.some((id, index) => id !== updateNeeded[index])
  const becameLive: ExecutionHostId[] = []
  const nextHosts = new Map<ExecutionHostId, BotHostEntry>()
  for (const { hostId, state, placeholder } of next.hosts) {
    const previous = hosts.get(hostId)
    if (previous?.state !== state) {
      changed = true
      if (state === 'live') {
        becameLive.push(hostId)
      }
    }
    const entry = previous ?? startingBotHostEntry(hostId, state)
    // A shared agent nothing was read or kept for yet shows its share's own row until its host answers.
    const fill = entry.listed === 'pending' && entry.bots.length === 0 ? placeholder : undefined
    entry.bots = fill ? stampBotHostEntries(hostId, [fill]) : entry.bots
    changed ||= fill !== undefined
    entry.state = state
    nextHosts.set(hostId, entry)
  }
  if (!changed) {
    return becameLive
  }
  listingHydrated = hydrated
  hosts.clear()
  for (const [hostId, entry] of nextHosts) {
    hosts.set(hostId, entry)
  }
  hostIds = nextIds
  liveHostIds = nextIds.filter((id) => hosts.get(id)?.state === 'live')
  updateNeeded = next.updateNeeded
  reflatten()
  beforePublish?.(becameLive)
  listeners.notify()
  return becameLive
}

/** A first read that failed settles the question, so nothing waits on it for the session. */
export function markBotsListFailed(hostId: ExecutionHostId): void {
  const entry = entryOf(hostId)
  if (!entry || entry.firstReadEnded) {
    return
  }
  entry.firstReadEnded = true
  if (entry.listed === 'pending') {
    entry.listed = 'failed'
  }
  listeners.notify()
}

/** Whether `hostId`'s first bot list read failed this session. */
export const readBotHostListFailed = (hostId: ExecutionHostId): boolean =>
  entryOf(hostId)?.listed === 'failed'

/** Whether `hostId` answered its bot list, so a bot missing from it is gone. */
export function readBotHostListed(hostId: ExecutionHostId): boolean {
  return entryOf(hostId)?.listed === 'read'
}

/** Whether some bot of `hostId` passes `expects`; true until its bots are listed. */
export const botsExpect = (hostId: ExecutionHostId, expects: (bot: Bot) => boolean): boolean =>
  !readBotHostListed(hostId) || readHostBots(hostId).some(expects)

/** The hosts whose bots are listed, in sidebar order, offline ones included. */
export function readBotHostIds(): readonly ExecutionHostId[] {
  return hostIds
}

/** The listed hosts that can be called now. */
export function readLiveBotHostIds(): readonly ExecutionHostId[] {
  return liveHostIds
}

/** Null for a host that lists no bots here. Whether it can be reached: `readBotHostDown`. */
export function readBotHostState(hostId: ExecutionHostId): BotHostState | null {
  return entryOf(hostId)?.state ?? null
}

/** Paired servers whose Orca is too old to list bots. */
export function readUpdateNeededBotHosts(): readonly ExecutionHostId[] {
  return updateNeeded
}

/** Whether any host has a bot; null until every host is first read, and true if a read failed. */
export function readHasBot(): boolean | null {
  let pending = false
  for (const id of hostIds) {
    const entry = entryOf(id)
    if (entry?.listed === 'failed' || (entry && entry.bots.length > 0)) {
      return true
    }
    // A disconnected host never read yet can't answer, so it doesn't hold the others' answer back.
    pending ||= entry?.state === 'live' && entry.listed === 'pending'
  }
  return pending ? null : false
}

/** Whether any bot is listed, or one still may be: a connected host's first read hasn't ended. */
export function readBotsListedOrPending(): boolean {
  return flattened.length > 0 || liveHostIds.some((id) => !entryOf(id)?.firstReadEnded)
}

/**
 * Whether every listed host has answered this session with no bot. A host shown from its kept last
 * read, still pending (offline included) or whose read failed may have bots, so it isn't known.
 */
export function readKnownNoBot(): boolean {
  return hostIds.every((id) => {
    const entry = entryOf(id)
    return entry?.listed === 'read' && entry.bots.length === 0
  })
}

export function readBotThreadReplies(hostId: ExecutionHostId): boolean {
  return entryOf(hostId)?.threadReplies ?? false
}

export function readConnectorNeedsSignIn(hostId: ExecutionHostId): boolean {
  return entryOf(hostId)?.connectorNeedsSignIn ?? false
}

export function readBotHostConnectorStatus(
  hostId: ExecutionHostId
): BotHostConnectorStatus | undefined {
  return entryOf(hostId)?.connectorStatus
}

let workIntros: ReadonlyMap<ExecutionHostId, BotWorkIntro> = new Map()
let workIntrosRead = false

/** What each computer says its owner was told of the work settings; the same map until one changes,
 *  and empty until every connected one was read once. */
export function readBotWorkIntros(): ReadonlyMap<ExecutionHostId, BotWorkIntro> {
  workIntrosRead ||=
    listingHydrated && liveHostIds.every((id) => entryOf(id)?.firstReadEnded === true)
  if (!workIntrosRead) {
    return workIntros
  }
  const next = new Map<ExecutionHostId, BotWorkIntro>()
  for (const id of liveHostIds) {
    const intro = entryOf(id)?.workIntro
    if (intro) {
      next.set(id, intro)
    }
  }
  if (next.size !== workIntros.size || [...next].some(([id, it]) => workIntros.get(id) !== it)) {
    workIntros = next
  }
  return workIntros
}

export function readBotWebhooks(hostId: ExecutionHostId): boolean | undefined {
  return entryOf(hostId)?.webhooks
}

export function readBotTeamsEvents(hostId: ExecutionHostId): boolean | undefined {
  return entryOf(hostId)?.teamsEvents
}

/** The bot's waits still waiting, soonest deadline first. */
export function readBotWaits(
  bot: Pick<Bot, 'id'> & { hostId: ExecutionHostId }
): readonly BotListWait[] {
  const waits = entryOf(bot.hostId)?.waits
  return waits && Object.hasOwn(waits, bot.id) ? waits[bot.id] : NO_WAITS
}

/** Whether the agent shows a paired server's prompt, as its host's last list read said. */
export function readBotPairedServerAsk(
  bot: Pick<Bot, 'id'> & { hostId: ExecutionHostId }
): boolean {
  const asks = entryOf(bot.hostId)?.pairedServerAskBotIds
  return asks ? askSet(asks).has(bot.id) : false
}

/** Hears later changes to the list without loading it; the sidebar keeps it loaded. */
export const subscribeToBotChanges = listeners.subscribe

/** Every listed host's bots, for code outside React; the sidebar keeps them loaded. */
export function readBots(): readonly Bot[] {
  return flattened
}

/** The same bots in the same order keep their list across host metadata changes. */
export function readBotRoster(): readonly Bot[] {
  return roster
}

let pausedBots: readonly Bot[] = []

/** The bots their host answered as paused this session, never from a kept list; stable until they change. */
export function readPausedBots(): readonly Bot[] {
  const next = flattened.filter((bot) => bot.paused && readBotHostListed(bot.hostId))
  if (next.length !== pausedBots.length || next.some((bot, i) => bot !== pausedBots[i])) {
    pausedBots = next
  }
  return pausedBots
}

export function readHasSyncedBot(): boolean {
  return (hasSyncedBot ??= flattened.some(botHasSyncedConnector))
}

const NO_HOST_BOTS: readonly Bot[] = []

/** One host's bots as last read; none, the same list every time, for a host that isn't listed. */
export function readHostBots(hostId: ExecutionHostId): readonly Bot[] {
  return entryOf(hostId)?.bots ?? NO_HOST_BOTS
}

/** The bot's Needs you items that aren't stale, as its host's last list read counted them; null before
 *  this session's read lands, or from an older host. */
export function readBotItemsNeedingOwner(
  bot: Pick<Bot, 'id'> & { hostId: ExecutionHostId }
): number | null {
  const counts = entryOf(bot.hostId)?.needsYou?.counts
  return counts ? (counts[bot.id] ?? 0) : null
}

/** The newest event by anyone but its owner among the bot's counted Needs you items; 0 for none. Null
 *  when its host hasn't counted, or is too old to say. */
export function readBotNeedsYouOthersLast(bot: Pick<Bot, 'id' | 'hostId'>): number | null {
  const othersLast = entryOf(bot.hostId)?.needsYou?.othersLast
  return othersLast ? (othersLast[bot.id] ?? 0) : null
}
