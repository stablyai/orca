// Bounded localStorage codec for remembering each bot or group panel's last open item across restarts.
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'

export const OPEN_BOT_ITEM_STORAGE_KEY = 'orca.bots.openItem.v1'
const MAX_ENTRIES = 64
const MAX_BYTES = 65_536
const MAX_KEYS = 256

export type StoredOpenItem = { uid: string; ownerKey?: string }
export type ColdRestorePhase = 'cold_pending' | 'cold_deferred' | 'settled'
export type ColdRestoreState = {
  phase: ColdRestorePhase
  stored: StoredOpenItem
  reported: boolean
  reason?: 'offline' | 'read_failed'
}
export type ColdWalkOpen = {
  uid: string
  ownerKey?: string
  restored?: true
  cold?: ColdRestoreState
}

export const storedOpenOf = (entry: ColdWalkOpen, isGroup: boolean): StoredOpenItem | undefined =>
  entry.cold
    ? entry.cold.stored
    : !isGroup
      ? { uid: entry.uid }
      : entry.ownerKey
        ? { uid: entry.uid, ownerKey: entry.ownerKey }
        : undefined

export function hydrateWalkEntry<T extends ColdWalkOpen>(
  hasKept: boolean,
  kept: T | null | undefined,
  botKey: string,
  isGroup: boolean,
  skipColdRestore: boolean | undefined,
  makeDiskOpen: (stored: StoredOpenItem, cold: ColdRestoreState) => T
): { open: T | null; persisted: StoredOpenItem | null | undefined } {
  if (hasKept) {
    if (!kept) {
      return { open: null, persisted: null }
    }
    if (kept.cold?.phase === 'cold_pending' || kept.cold?.phase === 'cold_deferred') {
      return skipColdRestore
        ? { open: null, persisted: undefined }
        : {
            open:
              kept.cold.phase === 'cold_deferred'
                ? { ...kept, cold: { ...kept.cold, phase: 'cold_pending' as const } }
                : kept,
            persisted: kept.cold.stored
          }
    }
    const warm = { ...kept, restored: true as const, cold: undefined }
    return { open: warm, persisted: storedOpenOf(warm, isGroup) }
  }
  if (skipColdRestore) {
    return { open: null, persisted: undefined }
  }
  const stored = readStoredOpenItem(botKey)
  return stored
    ? {
        open: makeDiskOpen(stored, { phase: 'cold_pending', stored, reported: false }),
        persisted: stored
      }
    : { open: null, persisted: null }
}

export const isGroupWalkKey = (botKey: string): boolean => botKey.startsWith('group:')

export function parseBotRefKey(key: unknown): { hostId: ExecutionHostId; botId: string } | null {
  if (typeof key !== 'string') {
    return null
  }
  const sep = key.indexOf('\u0000')
  const hostId =
    sep > 0 && sep < key.length - 1 ? parseExecutionHostId(key.slice(0, sep))?.id : null
  return hostId ? { hostId, botId: key.slice(sep + 1) } : null
}

export const sameStoredOpenItem = (
  a: StoredOpenItem | null | undefined,
  b: StoredOpenItem | null | undefined
): boolean =>
  (a?.uid ?? null) === (b?.uid ?? null) && (a?.ownerKey ?? null) === (b?.ownerKey ?? null)

function normalizeEntry(botKey: string, value: unknown): StoredOpenItem | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null
  }
  const uid: unknown = Reflect.get(value, 'uid')
  if (typeof uid !== 'string' || !uid || uid.trim() !== uid || /^\d+$/.test(uid)) {
    return null
  }
  if (!isGroupWalkKey(botKey)) {
    return { uid }
  }
  const ownerKey: unknown = Reflect.get(value, 'ownerKey')
  return typeof ownerKey === 'string' && parseBotRefKey(ownerKey) ? { uid, ownerKey } : null
}

function parseMap(raw: string | null): Map<string, StoredOpenItem> {
  const next = new Map<string, StoredOpenItem>()
  if (!raw || raw.length > MAX_BYTES) {
    return next
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return next
    }
    let seen = 0
    for (const key in parsed) {
      if (Object.hasOwn(parsed, key)) {
        if (++seen > MAX_KEYS) {
          break
        }
        const entry = normalizeEntry(key, Reflect.get(parsed, key))
        if (entry) {
          next.set(key, entry)
        }
      }
    }
  } catch {
    // Ignore corrupt JSON.
  }
  return next
}

export function readStoredOpenItem(botKey: string): StoredOpenItem | null {
  try {
    return parseMap(window.localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY)).get(botKey) ?? null
  } catch {
    return null
  }
}

/** Read-merge-writes `botKey` with LRU eviction at 64. When `expected` is given, writes only if disk still matches it. */
export function writeStoredOpenItem(
  botKey: string,
  value: StoredOpenItem | null,
  expected?: StoredOpenItem
): boolean {
  try {
    const current = parseMap(window.localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY))
    const existing = current.get(botKey)
    if (expected !== undefined && !sameStoredOpenItem(existing, expected)) {
      return false
    }
    if (value === null) {
      if (!existing) {
        return true
      }
      current.delete(botKey)
    } else {
      const normalized = normalizeEntry(botKey, value)
      if (!normalized) {
        return false
      }
      if (sameStoredOpenItem(existing, normalized)) {
        return true
      }
      current.delete(botKey)
      current.set(botKey, normalized)
      while (current.size > MAX_ENTRIES) {
        const oldest = current.keys().next().value
        if (oldest !== undefined) {
          current.delete(oldest)
        }
      }
    }
    if (current.size === 0) {
      window.localStorage.removeItem(OPEN_BOT_ITEM_STORAGE_KEY)
    } else {
      window.localStorage.setItem(
        OPEN_BOT_ITEM_STORAGE_KEY,
        JSON.stringify(Object.fromEntries(current))
      )
    }
    return true
  } catch {
    return false
  }
}
