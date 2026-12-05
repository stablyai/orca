import AsyncStorage from '@react-native-async-storage/async-storage'
import { useSyncExternalStore } from 'react'

export const HOME_BOT_ORDER_STORAGE_KEY = 'orca:home-bot-order:v1'
const STORAGE_VERSION = 1

export type HomeBotOrderState = {
  readonly pinnedKeys: readonly string[]
  readonly customOrderKeys: readonly string[]
}

export const EMPTY_HOME_BOT_ORDER: HomeBotOrderState = {
  pinnedKeys: [],
  customOrderKeys: []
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

export function togglePinnedBotKey(pinnedKeys: readonly string[], key: string): string[] {
  if (!key) {
    return [...pinnedKeys]
  }
  if (pinnedKeys.includes(key)) {
    return pinnedKeys.filter((entry) => entry !== key)
  }
  // Append newly pinned bots at the bottom of the pinned section so existing pins stay in place.
  return [...pinnedKeys, key]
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
export function partitionHomeBotRows<T extends { key: string }>(
  rows: readonly T[],
  order: HomeBotOrderState
): { pinnedRows: T[]; unpinnedRows: T[] } {
  const pinRank = new Map(order.pinnedKeys.map((key, index) => [key, index]))
  const customRank = new Map(order.customOrderKeys.map((key, index) => [key, index]))
  const pinnedRows: T[] = []
  const unpinned: { row: T; index: number }[] = []

  rows.forEach((row, index) => {
    if (pinRank.has(row.key)) {
      pinnedRows.push(row)
    } else {
      unpinned.push({ row, index })
    }
  })

  pinnedRows.sort((a, b) => (pinRank.get(a.key) ?? 0) - (pinRank.get(b.key) ?? 0))
  unpinned.sort((a, b) => {
    const rankA = customRank.get(a.row.key)
    const rankB = customRank.get(b.row.key)
    if (rankA !== undefined && rankB !== undefined) {
      return rankA - rankB
    }
    if (rankA !== undefined) {
      return -1
    }
    if (rankB !== undefined) {
      return 1
    }
    return a.index - b.index
  })

  return {
    pinnedRows,
    unpinnedRows: unpinned.map((entry) => entry.row)
  }
}

/**
 * Picks the rows shown in Feed's Bots section: pinned bots stay locked at the top in pin order,
 * unpinned bots follow custom order then default order, and pinning more than `minVisible` expands
 * the section so pinned bots are never cut off.
 */
export function selectFeedHomeBotRows<T extends { key: string }>(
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
// A change made while a read is in flight wins over that older read.
let changeCount = 0
let writes: Promise<void> = Promise.resolve()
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

export function reloadHomeBotOrder(): Promise<void> {
  const readAt = changeCount
  return writes
    .then(() => AsyncStorage.getItem(HOME_BOT_ORDER_STORAGE_KEY))
    .then((raw) => {
      if (changeCount === readAt) {
        adopt(parseHomeBotOrder(raw))
      }
    })
    .catch(() => undefined)
}

// Wait for the initial read before persisting an edit so a cold-launch tap merges into saved state.
let hydrated = false
const hydration = reloadHomeBotOrder().then(() => {
  hydrated = true
})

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
      void reloadHomeBotOrder()
    }
  })
  return writes
}

function updateOrder(transform: (current: HomeBotOrderState) => HomeBotOrderState): Promise<void> {
  const apply = () => persist(transform(snapshot))
  return hydrated ? apply() : hydration.then(apply)
}

export function toggleHomeBotPin(key: string): Promise<void> {
  return updateOrder((current) => ({
    ...current,
    pinnedKeys: togglePinnedBotKey(current.pinnedKeys, key)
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
