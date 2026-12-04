// Which marks decide a bot's items. On a host that keeps the read cursor below the oldest unread item
// (`itemsWatermark`), its own record (`bot.itemActivityMarks`, at most 500 a bot) with this window's sends over it:
// what is still queued over what is on its way over the host's last reply. Elsewhere this window's mark store, as
// before. The store holds every bot's marks up to 2,000 and evicts past that, so for a watermark host it is a display
// cache only: nothing read from it decides a row, and nothing it drops is sent.
import { useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import { readBotHostItemsWatermark, readBots } from '@/lib/bot-catalog-snapshot'
import type { BotRef } from '@/lib/bot-hosts'
import type { Bot } from '../../../shared/bot-types'
import {
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  botItemMarkKeysByBot,
  ownBotItemMark,
  sameBotItemActivityMark,
  type BotItemActivityMark
} from '../../../shared/bots/bot-item-activity-marks'
import { splitBotItemMarkKey } from './bot-item-mark-host-calls'
import {
  botKeyOf,
  currentAck,
  intents,
  overlay,
  readBotItemMarkOverlayVersion,
  subscribeBotItemMarkOverlay,
  sync,
  unsupportedHosts,
  type BotItemAck,
  type Marks
} from './bot-item-mark-host-state'
import { queueBotItemMark } from './bot-item-mark-host-sends'

export { readBotItemMarkOverlayVersion, subscribeBotItemMarkOverlay }

/** A number that moves whenever this window's sends over a host's marks change. */
export function useBotItemMarkOverlayVersion(): number {
  return useSyncExternalStore(subscribeBotItemMarkOverlay, readBotItemMarkOverlayVersion)
}

const NO_MARKS: Marks = Object.freeze({})
/** Bots whose composed marks are kept; past this the oldest is composed again when next read. */
const MAX_COMPOSED = 200

/** Whether the bot's host record, with this window's sends over it, decides its marks (else the store does). */
export function isBotItemMarkHostAuthority(hostId: ExecutionHostId): boolean {
  return sync.synced !== null && !unsupportedHosts.has(hostId) && readBotHostItemsWatermark(hostId)
}

/** `isBotItemMarkHostAuthority` for a host id read out of a mark or bot key. */
export function isBotItemMarkKeyHostAuthority(hostId: string): boolean {
  const id = normalizeExecutionHostId(hostId)
  return id !== null && isBotItemMarkHostAuthority(id)
}

let catalogIndex: { bots: readonly Bot[]; byKey: Map<string, Bot> } | null = null

function catalogBot(hostId: string, botId: string): Bot | undefined {
  const bots = readBots()
  if (catalogIndex?.bots !== bots) {
    catalogIndex = { bots, byKey: new Map(bots.map((bot) => [botKeyOf(bot.hostId, bot.id), bot])) }
  }
  return catalogIndex.byKey.get(botKeyOf(hostId, botId))
}

type Composed = {
  hostMarks: Marks | undefined
  ack: BotItemAck | undefined
  version: number
  marks: Marks
}
const composed = new Map<string, Composed>()

/** The host's record with the held reply, then each queued edit in order, over it: later wins. */
function composeHostMarks(
  hostMarks: Marks | undefined,
  ack: BotItemAck | undefined,
  botKey: string
): Marks {
  const queue = intents.get(botKey)?.queue
  if (!ack && !queue?.entries.some((entry) => entry.kind === 'marks')) {
    return hostMarks ?? NO_MARKS
  }
  const marks: Record<string, BotItemActivityMark> = { ...hostMarks }
  const put = (uid: string, mark: BotItemActivityMark | null): void => {
    if (mark) {
      marks[uid] = mark
    } else {
      delete marks[uid]
    }
  }
  for (const [uid, mark] of ack?.marks ?? []) {
    put(uid, mark)
  }
  for (const entry of queue?.entries ?? []) {
    if (entry.kind === 'marks') {
      for (const [uid, mark] of Object.entries(entry.marks)) {
        put(uid, mark)
      }
    }
  }
  return marks
}

let storeIndex: {
  store: Marks
  keysByBot: Map<string, string[]>
  byBot: Map<string, Marks>
} | null = null

/** The bot's marks in this window's store, by uid. */
function storeMarksOf(botKey: string): Marks {
  const store = useAppStore.getState().botItemActivityMarks
  if (storeIndex?.store !== store) {
    storeIndex = { store, keysByBot: botItemMarkKeysByBot(store), byBot: new Map() }
  }
  let marks = storeIndex.byBot.get(botKey)
  if (!marks) {
    const keys = storeIndex.keysByBot.get(botKey) ?? []
    marks =
      keys.length === 0
        ? NO_MARKS
        : Object.fromEntries(keys.map((key) => [key.slice(botKey.length + 1), store[key]]))
    storeIndex.byBot.set(botKey, marks)
  }
  return marks
}

/**
 * The bot's marks by uid, as they decide its rows: a new object whenever the host's record or this window's sends
 * over it change, the same one otherwise.
 */
export function readBotItemMarksForBot(bot: BotRef): Marks {
  const botKey = botKeyOf(bot.hostId, bot.id)
  if (!isBotItemMarkHostAuthority(bot.hostId)) {
    return storeMarksOf(botKey)
  }
  const hostMarks = catalogBot(bot.hostId, bot.id)?.itemActivityMarks
  const ack = currentAck(bot.hostId, botKey)
  const kept = composed.get(botKey)
  if (
    kept &&
    kept.hostMarks === hostMarks &&
    kept.ack === ack &&
    kept.version === overlay.version
  ) {
    return kept.marks
  }
  const marks = composeHostMarks(hostMarks, ack, botKey)
  composed.delete(botKey)
  composed.set(botKey, { hostMarks, ack, version: overlay.version, marks })
  const oldest = composed.size > MAX_COMPOSED ? composed.keys().next().value : undefined
  if (oldest !== undefined) {
    composed.delete(oldest)
  }
  return marks
}

/** One item's mark as it decides its row. */
export function readBotItemMarkForBot(bot: BotRef, uid: string): BotItemActivityMark | undefined {
  return ownBotItemMark(readBotItemMarksForBot(bot), uid)
}

/**
 * This window's edits of items' marks, by `hostId\0botId\0uid` (null deletes one). An item on a watermark host is
 * queued for its host first, so it is on its way before the store, which may evict, ever holds it; the store then
 * mirrors every edit for display.
 */
export function applyBotItemMarkEdits(
  patch: Readonly<Record<string, BotItemActivityMark | null>>
): void {
  const sends: [key: string, mark: BotItemActivityMark | null, unread: boolean][] = []
  for (const [key, mark] of Object.entries(patch)) {
    const parts = splitBotItemMarkKey(key)
    const hostId = normalizeExecutionHostId(parts?.hostId)
    if (!parts || !hostId || !isBotItemMarkHostAuthority(hostId)) {
      continue
    }
    const before = readBotItemMarkForBot({ hostId, id: parts.botId }, parts.uid)
    if (!sameBotItemActivityMark(before, mark ?? undefined)) {
      sends.push([key, mark, mark?.unread !== undefined && mark.unread !== before?.unread])
    }
  }
  for (const [key, mark, unread] of sends) {
    queueBotItemMark(key, mark, unread)
  }
  useAppStore.getState().applyBotItemActivityMarks({ ...patch })
}

export function resetBotItemMarksForBotForTest(): void {
  composed.clear()
  catalogIndex = null
  storeIndex = null
}
