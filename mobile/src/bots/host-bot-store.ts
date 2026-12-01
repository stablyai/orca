import { useSyncExternalStore } from 'react'
import type { BotRowStatus } from '../../../src/shared/bots/bot-row-status'
import type { ConnectorCloudStatus } from '../../../src/shared/bots/connector-cloud-status'
import { reuseEqualJson } from '../../../src/shared/reuse-equal-json'
import type { PhoneBot } from './host-bots-operations'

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
}

const entries = new Map<string, HostBotsEntry>()
const listeners = new Set<() => void>()

function notify(): void {
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function reuseHostBots(
  previous: readonly PhoneBot[] | undefined,
  next: readonly PhoneBot[]
): readonly PhoneBot[] {
  if (!previous) {
    return next
  }
  const previousById = new Map(previous.map((bot) => [bot.id, bot]))
  let same = previous.length === next.length
  const merged = next.map((bot, index) => {
    const prior = previousById.get(bot.id)
    const kept = prior ? reuseEqualJson(prior, bot) : bot
    same &&= kept === previous[index]
    return kept
  })
  return same ? previous : merged
}

export function publishHostBots(
  key: string,
  read: Pick<HostBotsEntry, 'bots' | 'hideBotCreated'> &
    Partial<Pick<HostBotsEntry, 'needsYou' | 'connectorStatus' | 'threadReplies'>>
): void {
  const previous = entries.get(key)
  const { hideBotCreated, needsYou = {}, connectorStatus, threadReplies = false } = read
  // Structural sharing keeps unchanged bots and nested arrays (such as offerAnswers) identical across refreshes.
  const bots = reuseHostBots(previous?.bots, read.bots)
  const reusedNeedsYou = previous ? reuseEqualJson(previous.needsYou, needsYou) : needsYou
  const reusedConnectorStatus = previous
    ? reuseEqualJson(previous.connectorStatus, connectorStatus)
    : connectorStatus
  if (
    previous &&
    previous.bots === bots &&
    previous.hideBotCreated === hideBotCreated &&
    previous.needsYou === reusedNeedsYou &&
    previous.connectorStatus === reusedConnectorStatus &&
    previous.threadReplies === threadReplies
  ) {
    return
  }
  entries.set(key, {
    bots,
    hideBotCreated,
    needsYou: reusedNeedsYou,
    connectorStatus: reusedConnectorStatus,
    threadReplies,
    statusByBotId: previous?.statusByBotId ?? new Map()
  })
  notify()
}

/** Takes a host's reply to an edit, so every screen shows it before the next read. */
export function publishHostBot(key: string, bot: PhoneBot): void {
  const entry = entries.get(key)
  if (!entry) {
    return
  }
  let changed = false
  const bots = entry.bots.map((current) => {
    if (current.id !== bot.id) {
      return current
    }
    const kept = reuseEqualJson(current, bot)
    changed ||= kept !== current
    return kept
  })
  if (!changed) {
    return
  }
  entries.set(key, {
    ...entry,
    bots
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

export function readHostBotsEntry(key: string): HostBotsEntry | null {
  return entries.get(key) ?? null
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
