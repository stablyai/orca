// Bot items cleared from Activity, by the newest event each was cleared at; someone else moving the item past
// it brings it back, as on desktop (activity-inbox-bot-item-marks.ts). The bot's host shares them between
// devices; this phone keeps its own too, since a host from before phones could send one refuses it.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useSyncExternalStore } from 'react'
import * as z from 'zod'
import {
  botItemActivityMarkKey,
  botItemActivityMarkPrefix
} from '../../../src/shared/bots/items/bot-item-activity-marks'
import { parseBotItemEventId, type BotItem } from '../../../src/shared/bots/items/bot-items'
import { clearBotItemOnHost } from '../bots/items/bot-item-operations'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { ActivityBotRow } from './activity-entries'

const STORAGE_KEY = 'orca:activityItemClears:v1'
const MAX_CLEARS = 500
const storedClears = z.record(z.string(), z.number().int().nonnegative().catch(-1))

type Clears = Readonly<Record<string, number>>

let clears: Clears = {}
let saving = Promise.resolve()
let loading: Promise<void> | null = null
const listeners = new Set<() => void>()

function setClears(next: Clears): void {
  clears = next
  listeners.forEach((listener) => listener())
}

export function botsWithClears(own: Clears): (bot: ActivityBotRow) => boolean {
  const keys = new Set(Object.keys(own).map((key) => key.slice(0, key.lastIndexOf('\0') + 1)))
  return ({ bot, placeKey }) =>
    (bot.itemsCleared ?? 0) > 0 ||
    keys.has(botItemActivityMarkPrefix(placeKey, bot.id)) ||
    Object.values(bot.itemActivityMarks ?? {}).some((mark) => mark.cleared !== undefined)
}

function load(): Promise<void> {
  loading ??= AsyncStorage.getItem(STORAGE_KEY)
    .then((raw) => {
      const stored = storedClears.safeParse(raw ? JSON.parse(raw) : {})
      if (stored.success) {
        // A clear made while this read was out is the newer one.
        const merged = Object.fromEntries(
          Object.entries(stored.data).filter(([, event]) => event >= 0)
        )
        for (const [key, event] of Object.entries(clears)) {
          const latest = Math.max(merged[key] ?? 0, event)
          delete merged[key]
          merged[key] = latest
        }
        setClears(Object.fromEntries(Object.entries(merged).slice(-MAX_CLEARS)))
      }
    })
    .catch(() => {
      // Never replace unread storage with just this session’s marks.
      loading = null
    })
  return loading
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  void load()
  return () => listeners.delete(listener)
}

export function useActivityItemClears(): Clears {
  return useSyncExternalStore(subscribe, () => clears)
}

const eventOf = (id: string): number => parseBotItemEventId(id) ?? 0
const clearKey = (bot: ActivityBotRow, item: Pick<BotItem, 'uid'>): string =>
  botItemActivityMarkKey(bot.placeKey, bot.bot.id, item.uid)

export function isActivityItemCleared(
  own: Clears,
  bot: ActivityBotRow,
  item: Pick<BotItem, 'uid' | 'othersLastEventId' | 'lastEventId'>
): boolean {
  const { itemActivityMarks, itemsCleared = 0 } = bot.bot
  const through = Math.max(
    own[clearKey(bot, item)] ?? -1,
    itemActivityMarks?.[item.uid]?.cleared ?? -1
  )
  return (
    eventOf(item.othersLastEventId) <= through ||
    (itemsCleared > 0 && eventOf(item.lastEventId) <= itemsCleared)
  )
}

export async function clearActivityItem(
  bot: ActivityBotRow,
  item: BotItem,
  client: RpcClient | null
): Promise<boolean> {
  const key = clearKey(bot, item)
  const event = Math.max(clears[key] ?? 0, eventOf(item.othersLastEventId))
  const { [key]: _previous, ...rest } = clears
  // Newest last, so the cap drops the oldest.
  setClears(Object.fromEntries([...Object.entries(rest), [key, event]].slice(-MAX_CLEARS)))
  saving = saving
    .then(load)
    .then(() => (loading ? AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(clears)) : undefined))
    .catch(() => undefined)
  if (client?.getState() === 'connected' && event > 0) {
    return clearBotItemOnHost(client, { botId: bot.bot.id, uid: item.uid, event })
  }
  return false
}
