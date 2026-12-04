import { useSyncExternalStore } from 'react'
import type { BotRowStatus } from '../../../src/shared/bots/bot-row-status'
import type { ConnectorCloudStatus } from '../../../src/shared/bots/connector-cloud-status'
import type { PhoneBot } from './host-bots-operations'
import type { BotOthersWork } from '../../../src/shared/bots/bot-others-work'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  acceptHostBotsAnswer,
  onHostBotsKeyDropped,
  type HostBotsLifetime
} from './host-bots-lifetime'

// Every screen reads a host's bots from here, so the list, a link and a bot's sheet show one answer.
type HostBotsEntry = {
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
  /** The host keeps each bot's read cursor below its oldest unread Needs you item; false from an older host. */
  itemsWatermark: boolean
}

/** Which read an answer came from: published only while its lifetime holds and nothing newer landed. */
export type HostBotsAnswerTicket = { life: HostBotsLifetime; client: RpcClient; seq: number }

const entries = new Map<string, HostBotsEntry>()
const listeners = new Set<() => void>()

function notify(): void {
  listeners.forEach((listener) => listener())
}

export function subscribeHostBots(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const subscribe = subscribeHostBots

const acceptedListeners = new Set<(key: string, seq: number, bots: readonly PhoneBot[]) => void>()

/** Hears each list answer published, with its read's seq: a reply acked before that read is retired. */
export function onHostBotsAccepted(
  listener: (key: string, seq: number, bots: readonly PhoneBot[]) => void
): () => void {
  acceptedListeners.add(listener)
  return () => acceptedListeners.delete(listener)
}

// A removed host, a replaced client or a reconnect takes the host's last answer with it.
onHostBotsKeyDropped((key) => {
  if (entries.delete(key)) {
    notify()
  }
})

/** Publishes a read's answer; false, changing nothing, when its read's lifetime ended or a newer one landed. */
export function publishHostBots(
  key: string,
  read: Pick<HostBotsEntry, 'bots' | 'hideBotCreated'> &
    Partial<
      Pick<HostBotsEntry, 'needsYou' | 'connectorStatus' | 'threadReplies' | 'itemsWatermark'>
    >,
  ticket: HostBotsAnswerTicket
): boolean {
  if (!acceptHostBotsAnswer(ticket.life, ticket.client, ticket.seq)) {
    return false
  }
  const {
    bots,
    hideBotCreated,
    needsYou = {},
    connectorStatus,
    threadReplies = false,
    itemsWatermark = false
  } = read
  entries.set(key, {
    bots,
    hideBotCreated,
    needsYou,
    connectorStatus,
    threadReplies,
    itemsWatermark,
    statusByBotId: entries.get(key)?.statusByBotId ?? new Map(),
    ...(entries.get(key)?.othersWork ? { othersWork: entries.get(key)?.othersWork } : {})
  })
  acceptedListeners.forEach((listener) => listener(key, ticket.seq, bots))
  notify()
  return true
}

/** The host's last published answer, outside React. */
export function readHostBotsEntry(key: string): HostBotsEntry | null {
  return entries.get(key) ?? null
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

export function useHostBotsEntry(key: string | null): HostBotsEntry | null {
  return useSyncExternalStore(
    subscribe,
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
