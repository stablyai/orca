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

export type GroupedHomeBotOrderRow = HomeBotOrderRow & {
  placeKey: string
  hostLabel: string
}

export type HomeBotComputerSection<T extends GroupedHomeBotOrderRow> = {
  placeKey: string
  label: string
  rows: T[]
}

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

export function migrateHomeBotOrderKeys(
  rows: readonly HomeBotOrderRow[],
  order: HomeBotOrderState
): HomeBotOrderState {
  const replacements = new Map<string, string>()
  for (const row of rows) {
    const key = homeBotOrderKey(row)
    if (key !== row.key) {
      replacements.set(row.key, key)
    }
  }
  const migrate = (keys: readonly string[]): readonly string[] => {
    let changed = false
    const seen = new Set<string>()
    const next: string[] = []
    for (const key of keys) {
      const replacement = replacements.get(key) ?? key
      changed ||= replacement !== key || seen.has(replacement)
      if (!seen.has(replacement)) {
        seen.add(replacement)
        next.push(replacement)
      }
    }
    return changed ? next : keys
  }
  const pinnedKeys = migrate(order.pinnedKeys)
  const customOrderKeys = migrate(order.customOrderKeys)
  return pinnedKeys === order.pinnedKeys && customOrderKeys === order.customOrderKeys
    ? order
    : { pinnedKeys, customOrderKeys }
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

export function serializeHomeBotOrder(state: HomeBotOrderState): string {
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
 * Reorders currently pinned keys from a visible proposal without re-pinning keys that were
 * already unpinned or dropping currently pinned keys omitted from the proposal.
 */
export function reorderPinnedBotKeys(
  pinnedKeys: readonly string[],
  visibleReorderedKeys: readonly string[]
): string[] {
  const currentPins = new Set(pinnedKeys)
  return mergeZoneOrder(
    pinnedKeys,
    visibleReorderedKeys.filter((key) => currentPins.has(key))
  )
}

function sortUnpinnedHomeBotRows<T extends HomeBotOrderRow>(
  rows: readonly T[],
  customOrderKeys: readonly string[]
): T[] {
  const customRank = new Map(customOrderKeys.map((key, index) => [key, index]))
  return rows
    .map((row, index) => ({ row, rank: customRank.get(homeBotOrderKey(row)), index }))
    .sort((a, b) => {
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
    .map((entry) => entry.row)
}

/**
 * Splits rows into pinned rows (locked in pin order) and unpinned rows (custom drag order first,
 * followed by the incoming default order for rows that have never been placed manually).
 */
export function partitionHomeBotRows<T extends HomeBotOrderRow>(
  rows: readonly T[],
  order: HomeBotOrderState
): { pinnedRows: T[]; unpinnedRows: T[] } {
  const resolved = migrateHomeBotOrderKeys(rows, order)
  const pinRank = new Map(resolved.pinnedKeys.map((key, index) => [key, index]))
  const pinned: { row: T; rank: number }[] = []
  const unpinned: T[] = []

  for (const row of rows) {
    const rank = pinRank.get(homeBotOrderKey(row))
    if (rank !== undefined) {
      pinned.push({ row, rank })
    } else {
      unpinned.push(row)
    }
  }

  pinned.sort((a, b) => a.rank - b.rank)

  return {
    pinnedRows: pinned.map((entry) => entry.row),
    unpinnedRows: sortUnpinnedHomeBotRows(unpinned, resolved.customOrderKeys)
  }
}

/**
 * Groups unpinned rows by computer in their incoming default order and applies `customOrderKeys`
 * within each section so dragging rows in one computer never reorders computer sections.
 */
export function groupUnpinnedHomeBotRowsByComputer<T extends GroupedHomeBotOrderRow>(
  rows: readonly T[],
  order: HomeBotOrderState
): HomeBotComputerSection<T>[] {
  const resolved = migrateHomeBotOrderKeys(rows, order)
  const pinSet = new Set(resolved.pinnedKeys)
  const byPlace = new Map<string, HomeBotComputerSection<T>>()
  for (const row of rows) {
    if (pinSet.has(homeBotOrderKey(row))) {
      continue
    }
    const existing = byPlace.get(row.placeKey)
    if (existing) {
      existing.rows.push(row)
    } else {
      byPlace.set(row.placeKey, { placeKey: row.placeKey, label: row.hostLabel, rows: [row] })
    }
  }
  return [...byPlace.values()].map((section) => ({
    ...section,
    rows: sortUnpinnedHomeBotRows(section.rows, resolved.customOrderKeys)
  }))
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
