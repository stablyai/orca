// Each listed host's last bot list, held apart from bot-catalog so store code can read it without importing the store.
import type { Bot } from '../../../shared/bot-types'
import type { BotListWait, BotListWaits } from '../../../shared/bots/bot-list-waits'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { keepBotHostList } from './bot-host-kept-lists'
import { reuseEqualJson } from '../../../shared/reuse-equal-json'
import type { BotNeedsYouCounts } from '../../../shared/bots/bot-change-scope'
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

export type { BotHostConnectorStatus, BotHostState }

const NO_WAITS: readonly BotListWait[] = []
const listeners = new Set<() => void>()
/** Hear a host's newer list read landing even when it changed nothing shown. */
const readTicketListeners = new Set<(hostId: ExecutionHostId) => void>()

// This computer, then each paired server that lists bots, in the server catalog's order.
const hosts = new Map<ExecutionHostId, BotHostEntry>([
  [LOCAL_EXECUTION_HOST_ID, emptyBotHostEntry('live')]
])
let hostIds: readonly ExecutionHostId[] = [...hosts.keys()]
let liveHostIds: readonly ExecutionHostId[] = hostIds
let flattened: readonly Bot[] = []
// Paired servers whose Orca is too old to list bots, for the sidebar's update line.
let updateNeeded: readonly ExecutionHostId[] = []

function entryOf(hostId: ExecutionHostId): BotHostEntry | undefined {
  return hosts.get(hostId)
}

function reflatten(): void {
  // One host hands out its own list, so a read never allocates and React sees a stable value.
  flattened =
    hostIds.length === 1
      ? (entryOf(hostIds[0])?.bots ?? [])
      : hostIds.flatMap((id) => entryOf(id)?.bots ?? [])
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
    waits?: BotListWaits
    pairedServerAskBotIds?: readonly string[]
    needsYou?: Readonly<Record<string, number>>
    needsYouOthersLast?: Readonly<Record<string, number>>
    needsYouAt?: number
    needsYouStaleInMs?: number
    connectorNeedsSignIn?: boolean
    connectorStatus?: BotHostConnectorStatus
    /** The host's `itemsWatermark` fact, taken only from a read sent in the entry's current epoch. */
    itemsWatermark?: { value: boolean; epoch: number; runtimeId: string | undefined }
    /** The read's send number (`botHostLinkReadMark`). */
    readSent?: number
  },
  hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
): void {
  const entry = entryOf(hostId)
  if (!entry) {
    return
  }
  if (answer?.itemsWatermark && answer.itemsWatermark.epoch !== entry.epoch) {
    // Sent before the host last went live or offline: its whole answer says nothing of the host now.
    return
  }
  const before = botHostEntryFacts(entry)
  const readSentBefore = entry.readSent
  // An unchanged bot keeps its object, so a row of one bot never re-renders for another's change.
  entry.bots = reuseEqualJson(entry.bots, stampBotHostEntries(hostId, next))
  if (answer) {
    entry.listed = 'read'
    entry.threadReplies = answer.threadReplies
    entry.webhooks = answer.webhooks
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
    entry.itemsWatermark = answer.itemsWatermark?.value === true
    entry.itemsWatermarkRuntimeId = entry.itemsWatermark
      ? answer.itemsWatermark?.runtimeId
      : undefined
    entry.readSent = Math.max(entry.readSent, answer.readSent ?? 0)
  }
  // An answer that changes nothing tells no one: every bot reader (sidebar, tab rows, Cmd+J, open
  // chats) would otherwise render again on each host notice.
  if (sameBotHostEntryFacts(before, botHostEntryFacts(entry))) {
    // Nothing a reader shows moved, but a reply held until a newer read lands is now superseded.
    if (entry.readSent > readSentBefore) {
      readTicketListeners.forEach((listener) => listener(hostId))
    }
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
  listeners.forEach((listener) => listener())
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
    listeners.forEach((listener) => listener())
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
  beforePublish?: (becameLive: readonly ExecutionHostId[]) => void
): ExecutionHostId[] {
  const nextIds = next.hosts.map((host) => host.hostId)
  let changed =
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
    if (previous && previous.state !== state) {
      // Live to offline or back: what its reads said of the host waits for a read of this connection.
      entry.itemsWatermark = false
      entry.itemsWatermarkRuntimeId = undefined
      entry.epoch += 1
    }
    entry.state = state
    nextHosts.set(hostId, entry)
  }
  if (!changed) {
    return becameLive
  }
  hosts.clear()
  for (const [hostId, entry] of nextHosts) {
    hosts.set(hostId, entry)
  }
  hostIds = nextIds
  liveHostIds = nextIds.filter((id) => hosts.get(id)?.state === 'live')
  updateNeeded = next.updateNeeded
  reflatten()
  beforePublish?.(becameLive)
  listeners.forEach((listener) => listener())
  return becameLive
}

/** A first read that failed settles the question, so nothing waits on it for the session. */
export function markBotsListFailed(hostId: ExecutionHostId): void {
  const entry = entryOf(hostId)
  if (entry?.listed === 'pending') {
    entry.listed = 'failed'
    listeners.forEach((listener) => listener())
  }
}

/** Whether `hostId`'s first bot list read failed this session. */
export const readBotHostListFailed = (hostId: ExecutionHostId): boolean =>
  entryOf(hostId)?.listed === 'failed'

/** Whether `hostId` answered its bot list, so a bot missing from it is gone. */
export function readBotHostListed(hostId: ExecutionHostId): boolean {
  return entryOf(hostId)?.listed === 'read'
}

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

/** Whether the host's read of this connection said it keeps read cursors below the oldest unread item. */
export function readBotHostItemsWatermark(hostId: ExecutionHostId): boolean {
  return entryOf(hostId)?.itemsWatermark ?? false
}

/** The runtime that said so; undefined for this computer, or a host that didn't. */
export function readBotHostItemsWatermarkRuntimeId(hostId: ExecutionHostId): string | undefined {
  return entryOf(hostId)?.itemsWatermarkRuntimeId
}

/** The send number of the host's newest full read published; 0 before one. */
export function readBotHostReadSent(hostId: ExecutionHostId): number {
  return entryOf(hostId)?.readSent ?? 0
}

/** Moves each time the host goes live or offline; null for a host that lists no bots here. */
export function readBotHostEpoch(hostId: ExecutionHostId): number | null {
  return entryOf(hostId)?.epoch ?? null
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

export function readBotWebhooks(hostId: ExecutionHostId): boolean | undefined {
  return entryOf(hostId)?.webhooks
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
  return entryOf(bot.hostId)?.pairedServerAskBotIds.includes(bot.id) ?? false
}

/** Hears later changes to the list without loading it; the sidebar keeps it loaded. */
export function subscribeToBotChanges(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Hears each newer list read of a host that changed nothing its readers show (`subscribeToBotChanges` hears the rest). */
export function subscribeBotHostReadTicket(
  listener: (hostId: ExecutionHostId) => void
): () => void {
  readTicketListeners.add(listener)
  return () => readTicketListeners.delete(listener)
}

/** Every listed host's bots, for code outside React; the sidebar keeps them loaded. */
export function readBots(): readonly Bot[] {
  return flattened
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
