import { PAGE_STORAGE_MAX_VALUE_CHARS } from '../mobile-web-shell/page-storage/page-storage-keys'

const MAX_TERMINAL_DISPLAY_MODE_ENTRIES = 100

export type DisplayModeWriteScope = { hostId: string; worktreeId: string }
export type DisplayModeWriteDelta = { key: string; mode: 'auto' | 'desktop' }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function trimOldestKeys(keys: Set<string>): void {
  while (keys.size > MAX_TERMINAL_DISPLAY_MODE_ENTRIES) {
    const oldest = keys.values().next().value
    if (oldest === undefined) {
      break
    }
    keys.delete(oldest)
  }
  let serialized = JSON.stringify([...keys])
  while (keys.size > 1 && serialized.length > PAGE_STORAGE_MAX_VALUE_CHARS) {
    const oldest = keys.values().next().value
    if (oldest === undefined) {
      break
    }
    keys.delete(oldest)
    serialized = JSON.stringify([...keys])
  }
}

function parseStoredTerminalDesktopWidthList(raw: string | null): unknown[] | null {
  if (raw === null) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (Array.isArray(parsed)) {
    return parsed
  }
  return isRecord(parsed) && Array.isArray(parsed.keys) ? parsed.keys : null
}

function parseTerminalDisplayModeWriteScopes(raw: string | null): {
  hasScopes: boolean
  scopes: DisplayModeWriteScope[]
} {
  if (raw === null) {
    return { hasScopes: false, scopes: [] }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { hasScopes: false, scopes: [] }
  }
  if (!isRecord(parsed) || !('scopes' in parsed)) {
    return { hasScopes: false, scopes: [] }
  }
  const scopes: DisplayModeWriteScope[] = []
  if (Array.isArray(parsed.scopes)) {
    for (const item of parsed.scopes) {
      if (
        isRecord(item) &&
        typeof item.hostId === 'string' &&
        item.hostId.length > 0 &&
        typeof item.worktreeId === 'string' &&
        item.worktreeId.length > 0
      ) {
        scopes.push({ hostId: item.hostId, worktreeId: item.worktreeId })
      }
    }
  }
  return { hasScopes: true, scopes }
}

function parseTerminalDisplayModeWriteDeltas(raw: string | null): {
  hasDeltas: boolean
  deltas: DisplayModeWriteDelta[]
} {
  if (raw === null) {
    return { hasDeltas: false, deltas: [] }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { hasDeltas: false, deltas: [] }
  }
  if (!isRecord(parsed) || !('deltas' in parsed)) {
    return { hasDeltas: false, deltas: [] }
  }
  const deltas: DisplayModeWriteDelta[] = []
  if (Array.isArray(parsed.deltas)) {
    for (const item of parsed.deltas) {
      if (
        isRecord(item) &&
        typeof item.key === 'string' &&
        item.key.length > 0 &&
        (item.mode === 'auto' || item.mode === 'desktop')
      ) {
        deltas.push({ key: item.key, mode: item.mode })
      }
    }
  }
  return { hasDeltas: true, deltas }
}

export function serializeScopedTerminalDisplayModes(
  keys: Set<string>,
  scopes: readonly DisplayModeWriteScope[],
  deltas: readonly DisplayModeWriteDelta[] = []
): string {
  const serialize = () =>
    scopes.length === 0 && deltas.length === 0
      ? JSON.stringify([...keys])
      : JSON.stringify({
          ...(scopes.length > 0 ? { scopes } : {}),
          ...(deltas.length > 0 ? { deltas } : {}),
          keys: [...keys]
        })
  let serialized = serialize()
  while (keys.size > 1 && serialized.length > PAGE_STORAGE_MAX_VALUE_CHARS) {
    const oldest = keys.values().next().value
    if (oldest === undefined) {
      break
    }
    keys.delete(oldest)
    serialized = serialize()
  }
  return serialized
}

export function parseStoredTerminalDesktopWidthKeys(raw: string | null): string[] {
  const list = parseStoredTerminalDesktopWidthList(raw)
  if (!list) {
    return []
  }
  const keys = new Set<string>()
  for (const item of list) {
    if (typeof item === 'string' && item.length > 0) {
      keys.delete(item)
      keys.add(item)
    }
  }
  trimOldestKeys(keys)
  return [...keys]
}

function mergeTerminalDisplayModesForPrefixes(
  existingRaw: string | null,
  incomingRaw: string | null,
  prefixes: readonly string[]
): string | null {
  const matches = (key: string) => prefixes.some((prefix) => key.startsWith(prefix))
  const { hasDeltas, deltas } = parseTerminalDisplayModeWriteDeltas(incomingRaw)
  if (hasDeltas) {
    // Apply per-key deltas so a stale page in the same workspace cannot drop sibling pins.
    const merged = new Set(parseStoredTerminalDesktopWidthKeys(existingRaw))
    for (const { key, mode } of deltas) {
      if (!matches(key)) {
        continue
      }
      merged.delete(key)
      if (mode === 'desktop') {
        merged.add(key)
      }
    }
    trimOldestKeys(merged)
    return JSON.stringify([...merged])
  }
  const merged = new Set<string>()
  for (const key of parseStoredTerminalDesktopWidthKeys(existingRaw)) {
    if (!matches(key)) {
      merged.add(key)
    }
  }
  for (const key of parseStoredTerminalDesktopWidthKeys(incomingRaw)) {
    if (matches(key)) {
      merged.delete(key)
      merged.add(key)
    }
  }
  trimOldestKeys(merged)
  return merged.size === 0 && incomingRaw === null ? null : JSON.stringify([...merged])
}

export function mergeTerminalDisplayModesForWorkspace(
  existingRaw: string | null,
  incomingRaw: string | null,
  hostId: string,
  worktreeId: string
): string | null {
  return mergeTerminalDisplayModesForPrefixes(existingRaw, incomingRaw, [
    `${hostId}\0${worktreeId}\0`
  ])
}

export function mergeTerminalDisplayModesForHostArea(
  existingRaw: string | null,
  incomingRaw: string | null,
  hostId: string
): string | null {
  const { hasScopes, scopes } = parseTerminalDisplayModeWriteScopes(incomingRaw)
  if (!hasScopes) {
    return mergeTerminalDisplayModesForPrefixes(existingRaw, incomingRaw, [`${hostId}\0`])
  }
  const allowedPrefixes = scopes
    .filter((scope) => scope.hostId === hostId && scope.worktreeId.length > 0)
    .map((scope) => `${hostId}\0${scope.worktreeId}\0`)
  if (allowedPrefixes.length === 0) {
    return existingRaw
  }
  return mergeTerminalDisplayModesForPrefixes(existingRaw, incomingRaw, allowedPrefixes)
}
