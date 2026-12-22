import type { QueryClient } from '@tanstack/react-query'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import { useCallback, useSyncExternalStore } from 'react'
import {
  createSameHostBotIndexCache,
  type SameHostBotIndex
} from '../../../src/shared/agent-session/view/messages/agent-message-sender-bot'
import type { BotRowStatus } from '../../../src/shared/bots/bot-row-status'
import type { ConnectorCloudStatus } from '../../../src/shared/bots/connector-cloud-status'
import type { PhoneBot } from './host-bots-operations'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import type { BotOthersWork } from '../../../src/shared/bots/bot-others-work'

// Every screen reads a host's bots from here, so the list, a link and a bot's sheet show one answer.
type HostBotsEntry = {
  listedUpdatedAt: number
  source?: number
  installationId?: string | null
  epoch?: string
  bots: readonly PhoneBot[]
  hideBotCreated: boolean
  /** The status the host list rolled up for each bot, which its header shows too. */
  statusByBotId: ReadonlyMap<string, BotRowStatus>
  /** Each bot's Needs you items that aren't stale, by bot id; empty from an older host. */
  needsYou: Readonly<Record<string, number>>
  /** This host's Orca Cloud link. A list that omits it clears a status kept from an older read. */
  connectorStatus?: ConnectorCloudStatus
  /** Its Orca Cloud answers an event in that event's thread; false from an older host. */
  threadReplies: boolean
  /** Each bot's work that is someone else's, as the list read it, which its panel's count leaves out. */
  othersWork?: Readonly<Record<string, BotOthersWork>>
}

type HostBotIndex = SameHostBotIndex<PhoneBot>

export type PendingHostBotRead = {
  source: number
  readers: number
  flight?: { epoch: string; reply: Promise<RpcResponse> }
}
export const pendingHostBotReads = new Map<string, PendingHostBotRead>()

const entries = new Map<string, HostBotsEntry>()
// The listing key each published bot object came from, so its upload reads only from that host.
const botHostKeys = new WeakMap<object, string>()
const indexForBots = createSameHostBotIndexCache<PhoneBot>()
const byIdForBots = new WeakMap<readonly PhoneBot[], ReadonlyMap<string, PhoneBot>>()
const listeners = new Set<() => void>()
const botsListeners = new Set<(changedKey?: string) => void>()
const statusListeners = new Set<(changedKey?: string) => void>()

function notify(): void {
  listeners.forEach((listener) => listener())
}

let botsVersion = 0

function notifyBots(changedKey?: string): void {
  botsVersion += 1
  notify()
  botsListeners.forEach((listener) => listener(changedKey))
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const once = (fn: () => void) => {
  let active = true
  return () => void (active && ((active = false), fn()))
}

/** Subscribes only to bot catalog edits, skipping status and othersWork ticks. */
export function subscribeHostBots(l: (changedKey?: string) => void, key?: string): () => void {
  void (botsListeners.add(l), key && bumpKey(key, 1))
  return once(() => (botsListeners.delete(l), void (key && bumpKey(key, -1))))
}

export const getHostBotsVersion = (): number => botsVersion

const subscribeToNothing = () => () => {}
const keyWatchers = new Map<string, number>()
const pendingEvict = new Set<string>()
let allWatchers = 0
const flushPending = (k: string) => {
  const ok = !allWatchers && !keyWatchers.get(k) && pendingEvict.delete(k)
  void (ok && entries.delete(k) && notifyBots(k))
}
const bumpKey = (k: string, d: number, n = (keyWatchers.get(k) ?? 0) + d) =>
  void (n > 0 ? keyWatchers.set(k, n) : (keyWatchers.delete(k), flushPending(k)))
const dropAll = () => void (--allWatchers === 0 && [...pendingEvict].forEach(flushPending))
const subAllBots = (l: () => void) => {
  const off = ((allWatchers += 1), subscribeHostBots(l))
  return once(() => (off(), dropAll()))
}
const useWatchSub = (k: string | null, sub: (l: () => void) => () => void) =>
  useCallback(
    (l: () => void) =>
      k === null ? () => {} : (bumpKey(k, 1), ((o) => once(() => (o(), bumpKey(k, -1))))(sub(l))),
    [k, sub]
  )
export const cancelPendingHostBotsEviction = (key: string): boolean => pendingEvict.delete(key)
export const evictUnwatchedHostBots = (key: string): boolean =>
  allWatchers > 0 || keyWatchers.get(key)
    ? (void (entries.has(key) && pendingEvict.add(key)), false)
    : (pendingEvict.delete(key), entries.delete(key) ? (notifyBots(key), true) : false)

const emptyCatalog: ReadonlyMap<string, readonly PhoneBot[]> = new Map()
let snapshotVersion = 0
let snapshot = emptyCatalog

export function forgetHostBots(pairedHostId: string): void {
  const prefix = `${pairedHostId}\n`
  const before = entries.size
  // Drop pending owners too, so a late list can't restore the removed host.
  for (const store of [pendingHostBotReads, entries]) {
    for (const key of store.keys()) {
      if (key === pairedHostId || key.startsWith(prefix)) {
        store.delete(key)
      }
    }
  }
  if (entries.size !== before) {
    // Release the cached lists even if no screen asks for the next snapshot.
    snapshot = emptyCatalog
    notifyBots()
    statusListeners.forEach((listener) => listener())
  }
}

function allListedHostBots(): ReadonlyMap<string, readonly PhoneBot[]> {
  if (snapshotVersion !== botsVersion) {
    const next = new Map<string, readonly PhoneBot[]>()
    for (const [key, entry] of entries) {
      next.set(key, entry.bots)
    }
    snapshot = next
    snapshotVersion = botsVersion
  }
  return snapshot
}

export function readListedHostBotsForSource(
  key: string,
  source?: number,
  installationId?: string | null
): readonly PhoneBot[] | undefined {
  const entry = entries.get(key)
  if (!entry || (source !== undefined && entry.source !== undefined && source !== entry.source)) {
    return undefined
  }
  const peerMismatch =
    installationId !== undefined &&
    (entry.source === undefined ||
      (source !== undefined && entry.source !== source) ||
      !installationId ||
      !entry.installationId ||
      entry.installationId !== installationId)
  return peerMismatch ? undefined : entry.bots
}

export function useListedHostBots(
  key: string | null,
  source?: number
): readonly PhoneBot[] | undefined {
  return useSyncExternalStore(
    useWatchSub(key, subscribeHostBots),
    () => (key === null ? undefined : readListedHostBotsForSource(key, source)),
    () => undefined
  )
}

export function useAllListedHostBots(enabled: boolean): ReadonlyMap<string, readonly PhoneBot[]> {
  return useSyncExternalStore(
    enabled ? subAllBots : subscribeToNothing,
    enabled ? allListedHostBots : () => emptyCatalog,
    () => emptyCatalog
  )
}

export function listedHostBotsUpdatedAt(key: string): number | null {
  return entries.get(key)?.listedUpdatedAt ?? null
}

export const listedHostBotsEpoch = (key: string): string | undefined => entries.get(key)?.epoch

export const listedHostBotsMeta = (
  key: string
): Pick<HostBotsEntry, 'source' | 'installationId' | 'epoch'> | undefined => entries.get(key)

export function publishHostBots(
  key: string,
  read: Pick<HostBotsEntry, 'bots' | 'hideBotCreated'> &
    Partial<Pick<HostBotsEntry, 'needsYou' | 'connectorStatus' | 'threadReplies'>>,
  source?: number,
  installationId?: string | null,
  epoch?: string
): void {
  pendingEvict.delete(key)
  const { bots, hideBotCreated, needsYou = {}, connectorStatus, threadReplies = false } = read
  for (const bot of bots) {
    botHostKeys.set(bot, key)
  }
  entries.set(key, {
    listedUpdatedAt: Date.now(),
    source,
    installationId,
    epoch,
    bots,
    hideBotCreated,
    needsYou,
    connectorStatus,
    threadReplies,
    statusByBotId: entries.get(key)?.statusByBotId ?? new Map(),
    ...(entries.get(key)?.othersWork ? { othersWork: entries.get(key)?.othersWork } : {})
  })
  notifyBots(key)
}

export const BOT_PURPOSES_FAMILY = 'bots.purposes'

/** Takes a host's reply to an edit, so every screen shows it before the next read. */
export function publishHostBot(key: string, bot: PhoneBot, queryClient: QueryClient): void {
  const [hostId, exec = LOCAL_EXECUTION_HOST_ID] = key.split('\n')
  const filter = { queryKey: ['orca', hostId, BOT_PURPOSES_FAMILY, { exec }] }
  // A first read in flight would otherwise absorb the invalidation and publish pre-edit purposes.
  void queryClient.cancelQueries(filter)
  void queryClient.invalidateQueries(filter)

  const entry = entries.get(key)
  if (!entry) {
    return
  }
  botHostKeys.set(bot, key)
  entries.set(key, {
    ...entry,
    bots: entry.bots.map((current) => (current.id === bot.id ? bot : current))
  })
  notifyBots(key)
}

export function publishHostBotStatuses(
  key: string,
  statusByBotId: ReadonlyMap<string, BotRowStatus>
): void {
  const entry = entries.get(key)
  const previous = entry?.statusByBotId
  if (
    !entry ||
    (previous?.size === statusByBotId.size &&
      [...statusByBotId].every(([botId, status]) => previous.get(botId) === status))
  ) {
    return
  }
  entries.set(key, { ...entry, statusByBotId })
  notify()
  statusListeners.forEach((listener) => listener(key))
}

/** Takes the list's read of each bot's others' work, so its panel counts as its row does. */
export function publishHostBotOthersWork(
  key: string,
  othersWork: Readonly<Record<string, BotOthersWork>> | undefined
): void {
  const entry = entries.get(key)
  if (!entry || entry.othersWork === othersWork) {
    return
  }
  entries.set(key, { ...entry, othersWork })
  notify()
}

/** A host's bots as last read, for a handler that needs them once rather than on each change. */
export function readListedHostBots(key: string): readonly PhoneBot[] {
  return entries.get(key)?.bots ?? []
}

/** The listing key this exact bot object was published under; copies have none. */
export function hostKeyOfBot(bot: object): string | undefined {
  return botHostKeys.get(bot)
}

/** Cached O(1) bot lookup maps for one host's current bot array. */
export function readHostBotIndex(key: string): HostBotIndex | null {
  const bots = entries.get(key)?.bots
  return bots ? indexForBots(bots) : null
}

/** O(1) lookup of one bot on a single host; null if that host hasn't listed it. */
export function readHostBotById(key: string, botId: string): PhoneBot | null {
  const bots = entries.get(key)?.bots
  if (!bots) {
    return null
  }
  let map = byIdForBots.get(bots)
  if (!map) {
    map = new Map(bots.map((bot) => [bot.id, bot]))
    byIdForBots.set(bots, map)
  }
  return map.get(botId) ?? null
}

export function useHostBotsEntry(key: string | null): HostBotsEntry | null {
  return useSyncExternalStore(
    useWatchSub(key, subscribe),
    () => (key ? (entries.get(key) ?? null) : null),
    () => null
  )
}

function botById(botId: string): PhoneBot | null {
  for (const entry of entries.values()) {
    const bot = entry.bots.find((candidate) => candidate.id === botId)
    if (bot) {
      return bot
    }
  }
  return null
}

/** A bot by id from whichever host listed it; null until a list holding it has been read. */
export function useHostBotById(botId: string): PhoneBot | null {
  return useSyncExternalStore(
    subscribe,
    () => botById(botId),
    () => null
  )
}

const NO_BOTS: readonly PhoneBot[] = []

function botsListing(botId: string): readonly PhoneBot[] {
  for (const entry of entries.values()) {
    if (entry.bots.some((candidate) => candidate.id === botId)) {
      return entry.bots
    }
  }
  return NO_BOTS
}

/** Every bot on the computer that lists this one; empty until a list holding it has been read. */
export function useHostBotsListing(botId: string): readonly PhoneBot[] {
  return useSyncExternalStore(
    subscribe,
    () => botsListing(botId),
    () => NO_BOTS
  )
}

/** A bot's rolled-up row status from its host; null until a list has drawn it. */
export function useHostBotStatus(hostKey: string | null, botId: string): BotRowStatus | null {
  const subscribeStatus = useCallback(
    (onStoreChange: () => void) => {
      if (hostKey === null) {
        return subscribeToNothing()
      }
      const listener = (changedKey?: string) => {
        if (changedKey === undefined || changedKey === hostKey) {
          onStoreChange()
        }
      }
      statusListeners.add(listener)
      return () => void statusListeners.delete(listener)
    },
    [hostKey]
  )
  return useSyncExternalStore(
    subscribeStatus,
    () => (hostKey === null ? null : (entries.get(hostKey)?.statusByBotId.get(botId) ?? null)),
    () => null
  )
}
