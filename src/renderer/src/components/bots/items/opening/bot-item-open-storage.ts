// Bounded localStorage codec for remembering each bot or group panel's last open item across restarts.
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'

export const OPEN_BOT_ITEM_STORAGE_KEY = 'orca.bots.openItem.v1'
const MAX_ENTRIES = 64
const MAX_CODE_UNITS = 65_536
const MAX_KEYS = 256

export type StoredOpenItem = { uid: string; ownerKey?: string }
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

const sameStoredOpenItem = (
  a: StoredOpenItem | null | undefined,
  b: StoredOpenItem | null | undefined
): boolean => a?.uid === b?.uid && a?.ownerKey === b?.ownerKey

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

function readMap(): Map<string, StoredOpenItem> {
  const result = new Map<string, StoredOpenItem>()
  const raw = window.localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY)
  if (!raw || raw.length > MAX_CODE_UNITS) {
    return result
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return result
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    for (const key of Object.keys(parsed).slice(0, MAX_KEYS)) {
      const entry = normalizeEntry(key, Reflect.get(parsed, key))
      if (entry) {
        result.set(key, entry)
      }
    }
  }
  return result
}

export function readStoredOpenItem(botKey: string): StoredOpenItem | null {
  try {
    return readMap().get(botKey) ?? null
  } catch {
    return null
  }
}

/** Read-merge-writes `botKey` with LRU eviction at 64. When `expected` is given, writes only if disk still matches it. */
export function writeStoredOpenItem(
  botKey: string,
  value: StoredOpenItem | null,
  expected?: StoredOpenItem | null
): boolean {
  try {
    const current = readMap()
    const existing = current.get(botKey)
    if (expected !== undefined && !sameStoredOpenItem(existing, expected)) {
      return false
    }
    const next = value && normalizeEntry(botKey, value)
    if (value && !next) {
      return false
    }
    if (sameStoredOpenItem(existing, next)) {
      return true
    }
    current.delete(botKey)
    if (next) {
      current.set(botKey, next)
    }
    if (current.size) {
      const entries = Array.from(current).slice(-MAX_ENTRIES)
      window.localStorage.setItem(
        OPEN_BOT_ITEM_STORAGE_KEY,
        JSON.stringify(Object.fromEntries(entries))
      )
    } else {
      window.localStorage.removeItem(OPEN_BOT_ITEM_STORAGE_KEY)
    }
    return true
  } catch {
    return false
  }
}
