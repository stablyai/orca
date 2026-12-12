import AsyncStorage from '@react-native-async-storage/async-storage'
import { useEffect, useSyncExternalStore } from 'react'
import {
  EMPTY_HOME_BOT_ORDER,
  HOME_BOT_ORDER_STORAGE_KEY,
  mergeZoneOrder,
  migrateHomeBotOrderKeys,
  parseHomeBotOrder,
  reorderPinnedBotKeys,
  serializeHomeBotOrder,
  setPinnedBotKey,
  type HomeBotOrderRow,
  type HomeBotOrderState
} from './home-bot-order-state'

export {
  EMPTY_HOME_BOT_ORDER,
  HOME_BOT_ORDER_STORAGE_KEY,
  groupUnpinnedHomeBotRowsByComputer,
  homeBotOrderKey,
  mergeZoneOrder,
  migrateHomeBotOrderKeys,
  parseHomeBotOrder,
  partitionHomeBotRows,
  reorderPinnedBotKeys,
  selectFeedHomeBotRows,
  setPinnedBotKey,
  type GroupedHomeBotOrderRow,
  type HomeBotComputerSection,
  type HomeBotOrderRow,
  type HomeBotOrderState
} from './home-bot-order-state'

let snapshot: HomeBotOrderState = EMPTY_HOME_BOT_ORDER
let hydrationState: 'unloaded' | 'loading' | 'ready' = 'unloaded'
let hydrationPromise: Promise<boolean> | null = null
// A change made while a read is in flight wins over that older read.
let changeCount = 0
let writes: Promise<void> = Promise.resolve()
let pendingMutations: Promise<void> = Promise.resolve()
const listeners = new Set<() => void>()

function sameKeyList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((key, index) => key === b[index])
}

function adopt(next: HomeBotOrderState): void {
  if (
    sameKeyList(snapshot.pinnedKeys, next.pinnedKeys) &&
    sameKeyList(snapshot.customOrderKeys, next.customOrderKeys)
  ) {
    return
  }
  snapshot = next
  for (const listener of listeners) {
    listener()
  }
}

export function reloadHomeBotOrder(): Promise<boolean> {
  const readAt = changeCount
  if (hydrationState === 'unloaded') {
    hydrationState = 'loading'
  }
  const read = writes
    .then(() => AsyncStorage.getItem(HOME_BOT_ORDER_STORAGE_KEY))
    .then((raw) => {
      if (changeCount === readAt) {
        adopt(parseHomeBotOrder(raw))
      }
      hydrationState = 'ready'
      return true
    })
    .catch(() => {
      if (hydrationState === 'loading') {
        hydrationState = 'unloaded'
      }
      return false
    })
    .finally(() => {
      if (hydrationPromise === read) {
        hydrationPromise = null
      }
    })
  hydrationPromise = read
  return read
}

// Start the initial read once; failed reads leave hydration unloaded so later edits re-read first.
void reloadHomeBotOrder()

function ensureHydrated(): Promise<boolean> {
  if (hydrationState === 'ready') {
    return Promise.resolve(true)
  }
  return hydrationPromise ?? reloadHomeBotOrder()
}

function persist(next: HomeBotOrderState): Promise<void> {
  changeCount += 1
  const change = changeCount
  adopt(next)
  const isEmpty = next.pinnedKeys.length === 0 && next.customOrderKeys.length === 0
  // Queue writes so a slower earlier save cannot overwrite a newer pin or reorder.
  const write = writes.then(() =>
    isEmpty
      ? AsyncStorage.removeItem(HOME_BOT_ORDER_STORAGE_KEY)
      : AsyncStorage.setItem(HOME_BOT_ORDER_STORAGE_KEY, serializeHomeBotOrder(next))
  )
  writes = write.catch(() => {
    if (changeCount === change) {
      hydrationState = 'unloaded'
      void reloadHomeBotOrder()
    }
  })
  return writes
}

function updateOrder(
  transform: (current: HomeBotOrderState) => HomeBotOrderState
): Promise<boolean> {
  // Serialize every mutation behind hydration and earlier writes so request order is preserved.
  const run = pendingMutations.then(async () => {
    const ok = await ensureHydrated()
    if (!ok) {
      return false
    }
    await persist(transform(snapshot))
    return true
  })
  pendingMutations = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

export function migrateHomeBotOrderForRows(rows: readonly HomeBotOrderRow[]): Promise<boolean> {
  return updateOrder((current) => migrateHomeBotOrderKeys(rows, current))
}

export function setHomeBotPinned(key: string, pinned: boolean): Promise<boolean> {
  return updateOrder((current) => ({
    ...current,
    pinnedKeys: setPinnedBotKey(current.pinnedKeys, key, pinned)
  }))
}

export function reorderPinnedHomeBots(orderedKeys: readonly string[]): Promise<boolean> {
  return updateOrder((current) => ({
    ...current,
    pinnedKeys: reorderPinnedBotKeys(current.pinnedKeys, orderedKeys)
  }))
}

export function reorderUnpinnedHomeBots(orderedKeys: readonly string[]): Promise<boolean> {
  return updateOrder((current) => ({
    ...current,
    customOrderKeys: mergeZoneOrder(current.customOrderKeys, orderedKeys)
  }))
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getHomeBotOrderSnapshot(): HomeBotOrderState {
  return snapshot
}

export function useHomeBotOrder(rows: readonly HomeBotOrderRow[]): HomeBotOrderState {
  const stored = useSyncExternalStore(subscribe, getHomeBotOrderSnapshot)
  const order = migrateHomeBotOrderKeys(rows, stored)
  useEffect(() => {
    if (order !== stored && hydrationState === 'ready') {
      void migrateHomeBotOrderForRows(rows)
    }
  }, [order, rows, stored])
  return order
}
