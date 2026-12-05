import AsyncStorage from '@react-native-async-storage/async-storage'
import { useSyncExternalStore } from 'react'

export const HOME_BOT_ORDER_STORAGE_KEY = 'orca:home-bot-order:v1'
const STORAGE_VERSION = 1

export type HomeBotOrderState = {
  readonly pinnedKeys: readonly string[]
  readonly customOrderKeys: readonly string[]
}

export type HomeBotOrderRow =
  | { key: string; kind: 'bot'; installationId?: string; bot: { id: string } }
  | { key: string; kind: 'group'; installationId?: string; group: { id: string } }
  | { key: string; kind: 'shared'; installationId?: string }

export const EMPTY_HOME_BOT_ORDER: HomeBotOrderState = {
  pinnedKeys: [],
  customOrderKeys: []
}

/**
 * Stable preference key for Home pins and manual order. Uses `installationId` when present so a
 * bot or group keeps its pin and position when its computer switches between direct and relayed
 * routes; falls back to `row.key` when no installation id is available.
 */
export function homeBotOrderKey(row: HomeBotOrderRow): string {
  if (row.installationId) {
    if (row.kind === 'bot') {
      return `install:${row.installationId}\nbot:${row.bot.id}`
    }
    if (row.kind === 'group') {
      return `install:${row.installationId}\ngroup:${row.group.id}`
    }
  }
  return row.key
}

function uniqueNonEmptyStrings(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of raw) {
    if (typeof item === 'string' && item.length > 0 && !seen.has(item)) {
      seen.add(item)
      result.push(item)
    }
  }
  return result
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseHomeBotOrder(raw: string | null | undefined): HomeBotOrderState {
  if (!raw) {
    return EMPTY_HOME_BOT_ORDER
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) {
      return EMPTY_HOME_BOT_ORDER
    }
    return {
      pinnedKeys: uniqueNonEmptyStrings(parsed.pinnedKeys),
      customOrderKeys: uniqueNonEmptyStrings(parsed.customOrderKeys)
    }
  } catch {
    return EMPTY_HOME_BOT_ORDER
  }
}

function serializeHomeBotOrder(state: HomeBotOrderState): string {
  return JSON.stringify({
    v: STORAGE_VERSION,
    pinnedKeys: state.pinnedKeys,
    customOrderKeys: state.customOrderKeys
  })
}

export function setPinnedBotKey(
  pinnedKeys: readonly string[],
  key: string,
  pinned: boolean
): string[] {
  if (!key) {
    return [...pinnedKeys]
  }
  const hasKey = pinnedKeys.includes(key)
  if (pinned) {
    // Append newly pinned bots at the bottom of the pinned section so existing pins stay in place.
    return hasKey ? [...pinnedKeys] : [...pinnedKeys, key]
  }
  return hasKey ? pinnedKeys.filter((entry) => entry !== key) : [...pinnedKeys]
}

/**
 * Merges a visible zone's new key order into `existingOrder` without moving keys outside that zone
 * (for example, bots on an offline computer or another computer section).
 */
export function mergeZoneOrder(
  existingOrder: readonly string[],
  visibleReorderedKeys: readonly string[]
): string[] {
  const ordered = uniqueNonEmptyStrings(visibleReorderedKeys)
  if (ordered.length === 0) {
    return uniqueNonEmptyStrings(existingOrder)
  }
  const existing = uniqueNonEmptyStrings(existingOrder)
  const visible = new Set(ordered)
  const slots: number[] = []
  existing.forEach((key, index) => {
    if (visible.has(key)) {
      slots.push(index)
    }
  })
  if (slots.length === 0) {
    return [...existing, ...ordered]
  }
  const result = [...existing]
  for (let i = 0; i < slots.length; i++) {
    result[slots[i]!] = ordered[i]!
  }
  const extra = ordered.slice(slots.length)
  if (extra.length > 0) {
    const insertAt = slots[slots.length - 1]! + 1
    result.splice(insertAt, 0, ...extra)
  }
  return result
}

/**
 * Splits rows into pinned rows (locked in pin order) and unpinned rows (custom drag order first,
 * followed by the incoming default order for rows that have never been placed manually).
 */
export function partitionHomeBotRows<T extends HomeBotOrderRow>(
  rows: readonly T[],
  order: HomeBotOrderState
): { pinnedRows: T[]; unpinnedRows: T[] } {
  const pinRank = new Map(order.pinnedKeys.map((key, index) => [key, index]))
  const customRank = new Map(order.customOrderKeys.map((key, index) => [key, index]))
  const pinned: { row: T; rank: number }[] = []
  const unpinned: { row: T; rank: number | undefined; index: number }[] = []

  rows.forEach((row, index) => {
    const prefKey = homeBotOrderKey(row)
    const rank = pinRank.get(prefKey)
    if (rank !== undefined) {
      pinned.push({ row, rank })
    } else {
      unpinned.push({ row, rank: customRank.get(prefKey), index })
    }
  })

  pinned.sort((a, b) => a.rank - b.rank)
  unpinned.sort((a, b) => {
    if (a.rank !== undefined && b.rank !== undefined) {
      return a.rank - b.rank
    }
    if (a.rank !== undefined) {
      return -1
    }
    if (b.rank !== undefined) {
      return 1
    }
    return a.index - b.index
  })

  return {
    pinnedRows: pinned.map((entry) => entry.row),
    unpinnedRows: unpinned.map((entry) => entry.row)
  }
}

/**
 * Picks the rows shown in Feed's Bots section: pinned bots stay locked at the top in pin order,
 * unpinned bots follow custom order then default order, and pinning more than `minVisible` expands
 * the section so pinned bots are never cut off.
 */
export function selectFeedHomeBotRows<T extends HomeBotOrderRow>(
  rows: readonly T[],
  order: HomeBotOrderState,
  minVisible = 3
): {
  shownRows: T[]
  pinnedKeys: ReadonlySet<string>
  hasMore: boolean
} {
  const { pinnedRows, unpinnedRows } = partitionHomeBotRows(rows, order)
  const ordered = [...pinnedRows, ...unpinnedRows]
  const limit = Math.max(minVisible, pinnedRows.length)
  const shownRows = ordered.slice(0, limit)
  return {
    shownRows,
    pinnedKeys: new Set(pinnedRows.map((row) => row.key)),
    hasMore: ordered.length > shownRows.length
  }
}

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

function updateOrder(transform: (current: HomeBotOrderState) => HomeBotOrderState): Promise<void> {
  if (hydrationState === 'ready') {
    return persist(transform(snapshot))
  }
  // Wait for a successful read before mutating so slow or failed reads never overwrite saved state.
  const run = pendingMutations.then(async () => {
    const ok = await ensureHydrated()
    if (!ok) {
      return
    }
    await persist(transform(snapshot))
  })
  pendingMutations = run.catch(() => undefined)
  return run
}

export function setHomeBotPinned(key: string, pinned: boolean): Promise<void> {
  return updateOrder((current) => ({
    ...current,
    pinnedKeys: setPinnedBotKey(current.pinnedKeys, key, pinned)
  }))
}

export function reorderPinnedHomeBots(orderedKeys: readonly string[]): Promise<void> {
  return updateOrder((current) => ({
    ...current,
    pinnedKeys: mergeZoneOrder(current.pinnedKeys, orderedKeys)
  }))
}

export function reorderUnpinnedHomeBots(orderedKeys: readonly string[]): Promise<void> {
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

export function useHomeBotOrder(): HomeBotOrderState {
  return useSyncExternalStore(subscribe, () => snapshot)
}
