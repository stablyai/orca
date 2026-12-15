import { useSyncExternalStore } from 'react'
import type { BotRowStatus } from '../../../src/shared/bots/bot-row-status'
import type { ConnectorCloudStatus } from '../../../src/shared/bots/connector-cloud-status'
import type { PhoneBot } from './host-bots-operations'
import type { BotOthersWork } from '../../../src/shared/bots/bot-others-work'

// Every screen reads a host's bots from here, so the list, a link and a bot's sheet show one answer.
export type HostBotsEntry = {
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

const entries = new Map<string, HostBotsEntry>()
let entriesSnapshot: ReadonlyMap<string, HostBotsEntry> = new Map()
const EMPTY_ENTRIES: ReadonlyMap<string, HostBotsEntry> = new Map()
const listeners = new Set<() => void>()

function notify(): void {
  entriesSnapshot = new Map(entries)
  listeners.forEach((listener) => listener())
}

const readEntriesSnapshot = (): ReadonlyMap<string, HostBotsEntry> => entriesSnapshot
const readEmptyEntriesSnapshot = (): ReadonlyMap<string, HostBotsEntry> => EMPTY_ENTRIES
const subscribeNothing = (): (() => void) => () => {}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function publishHostBots(
  key: string,
  read: Pick<HostBotsEntry, 'bots' | 'hideBotCreated'> &
    Partial<Pick<HostBotsEntry, 'needsYou' | 'connectorStatus' | 'threadReplies'>>
): void {
  const { bots, hideBotCreated, needsYou = {}, connectorStatus, threadReplies = false } = read
  entries.set(key, {
    bots,
    hideBotCreated,
    needsYou,
    connectorStatus,
    threadReplies,
    statusByBotId: entries.get(key)?.statusByBotId ?? new Map(),
    ...(entries.get(key)?.othersWork ? { othersWork: entries.get(key)?.othersWork } : {})
  })
  notify()
}

/** Takes a host's reply to an edit, so every screen shows it before the next read. */
export function publishHostBot(key: string, bot: PhoneBot): void {
  const entry = entries.get(key)
  if (!entry) {
    return
  }
  entries.set(key, {
    ...entry,
    bots: entry.bots.map((current) => (current.id === bot.id ? bot : current))
  })
  notify()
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

/** Whether `key` has already been read into the shared host-bot store. */
export function hasHostBotsEntry(key: string): boolean {
  return entries.has(key)
}

export function useHostBotsEntry(key: string | null): HostBotsEntry | null {
  return useSyncExternalStore(
    subscribe,
    () => (key ? (entries.get(key) ?? null) : null),
    () => null
  )
}

/** Cached snapshot of every listed host's bots; skips subscription while `enabled` is false. */
export function useHostBotsEntries(enabled = true): ReadonlyMap<string, HostBotsEntry> {
  return useSyncExternalStore(
    enabled ? subscribe : subscribeNothing,
    enabled ? readEntriesSnapshot : readEmptyEntriesSnapshot,
    readEmptyEntriesSnapshot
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

function statusOf(botId: string): BotRowStatus | null {
  for (const entry of entries.values()) {
    const status = entry.statusByBotId.get(botId)
    if (status) {
      return status
    }
  }
  return null
}

/** A bot's rolled-up row status from whichever host listed it; null until a list has drawn it. */
export function useHostBotStatus(botId: string): BotRowStatus | null {
  return useSyncExternalStore(
    subscribe,
    () => statusOf(botId),
    () => null
  )
}
