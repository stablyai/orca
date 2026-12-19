import { useEffect } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { PAGE_STORAGE_MAX_VALUE_CHARS } from '../mobile-web-shell/page-storage/page-storage-keys'
import { useShellStorage } from '../platform/shell-storage/shell-storage'
import { persistMirrored, subscribeMirroredKey } from './mirrored-storage-keys'

export const TERMINAL_DISPLAY_MODES_STORAGE_KEY = 'orca:terminalDisplayModes'
const MAX_TERMINAL_DISPLAY_MODE_ENTRIES = 100

const pinnedKeys = new Set<string>()
// Explicit toggles made before cold-start hydration finishes; merged on top of stored entries.
const pendingLocalChoices = new Map<string, 'auto' | 'desktop'>()

let hydrated = false
let mirrorSubscribed = false
let lastAdoptedShellRaw: string | null | undefined = undefined
let writes: Promise<void> = Promise.resolve()
let initialHydration: Promise<void> | null = null

function makeTerminalDisplayModeKey(
  hostId: string | null | undefined,
  worktreeId: string | null | undefined,
  tabId: string | null | undefined
): string | null {
  return hostId && worktreeId && tabId ? `${hostId}\0${worktreeId}\0${tabId}` : null
}

function trimOldestKeys(keys: Set<string>): void {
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

export function parseStoredTerminalDesktopWidthKeys(raw: string | null): string[] {
  if (raw === null) {
    return []
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) {
    return []
  }
  const keys = new Set<string>()
  for (const item of parsed) {
    if (typeof item === 'string' && item.length > 0) {
      keys.delete(item)
      keys.add(item)
    }
  }
  trimOldestKeys(keys)
  return [...keys]
}

function adoptStoredKeys(
  raw: string | null,
  overlay: Map<string, 'auto' | 'desktop'> | null
): void {
  // Older native shells refuse writes to newly negotiated keys; an empty read must not wipe in-memory pins.
  if (raw === null && pinnedKeys.size > 0) {
    return
  }
  const next = new Set(parseStoredTerminalDesktopWidthKeys(raw))
  if (overlay) {
    for (const [key, mode] of overlay) {
      next.delete(key)
      if (mode === 'desktop') {
        next.add(key)
      }
    }
    trimOldestKeys(next)
  }
  pinnedKeys.clear()
  for (const key of next) {
    pinnedKeys.add(key)
  }
}

function ensureMirrorSubscription(): void {
  if (mirrorSubscribed) {
    return
  }
  mirrorSubscribed = true
  subscribeMirroredKey(TERMINAL_DISPLAY_MODES_STORAGE_KEY, (raw, source) => {
    if (source === 'page') {
      adoptStoredKeys(raw, pendingLocalChoices.size > 0 ? pendingLocalChoices : null)
      hydrated = true
    }
  })
}

export function adoptShellTerminalDisplayModesSnapshot(shellRaw: string | null): void {
  ensureMirrorSubscription()
  if (shellRaw === lastAdoptedShellRaw) {
    return
  }
  const isFirstAdopt = lastAdoptedShellRaw === undefined
  lastAdoptedShellRaw = shellRaw
  const overlay = new Map(pendingLocalChoices)
  if (isFirstAdopt && pinnedKeys.size > 0) {
    for (const key of pinnedKeys) {
      if (!overlay.has(key)) {
        overlay.set(key, 'desktop')
      }
    }
  }
  adoptStoredKeys(shellRaw, overlay.size > 0 ? overlay : null)
  hydrated = true
}

/** Subscribes to web-shell storage refreshes so cross-WebView display-mode updates reach already-hydrated pages. */
export function useSyncShellTerminalDisplayModes(): void {
  const shellStorage = useShellStorage()
  const shellRaw = shellStorage?.[TERMINAL_DISPLAY_MODES_STORAGE_KEY] ?? null
  useEffect(() => {
    if (shellStorage !== null) {
      adoptShellTerminalDisplayModesSnapshot(shellRaw)
    }
  }, [shellRaw, shellStorage])
}

/** Lazy-loads persisted per-terminal Desktop width pins once from AsyncStorage. */
export function ensureTerminalDisplayModesLoaded(): Promise<void> {
  ensureMirrorSubscription()
  if (hydrated) {
    return Promise.resolve()
  }
  if (initialHydration) {
    return initialHydration
  }
  const read = writes
    .then(() => AsyncStorage.getItem(TERMINAL_DISPLAY_MODES_STORAGE_KEY))
    .then((raw) => {
      adoptStoredKeys(raw, pendingLocalChoices.size > 0 ? pendingLocalChoices : null)
      hydrated = true
    })
    .catch(() => {
      // Leave hydrated false on failed startup reads so a later save retries reading storage first.
    })
    .finally(() => {
      if (initialHydration === read) {
        initialHydration = null
      }
    })
  initialHydration = read
  return read
}

export function isTerminalDesktopWidthSaved(
  hostId: string | null | undefined,
  worktreeId: string | null | undefined,
  tabId: string | null | undefined,
  shellRaw?: string | null
): boolean {
  const key = makeTerminalDisplayModeKey(hostId, worktreeId, tabId)
  if (!key) {
    return false
  }
  if (pinnedKeys.has(key)) {
    return true
  }
  return (
    lastAdoptedShellRaw === undefined &&
    typeof shellRaw === 'string' &&
    parseStoredTerminalDesktopWidthKeys(shellRaw).includes(key)
  )
}

export function saveTerminalDisplayModeChoice(
  hostId: string | null | undefined,
  worktreeId: string | null | undefined,
  tabId: string | null | undefined,
  mode: 'auto' | 'desktop'
): Promise<void> {
  const key = makeTerminalDisplayModeKey(hostId, worktreeId, tabId)
  if (!key) {
    return Promise.resolve()
  }
  ensureMirrorSubscription()
  pendingLocalChoices.delete(key)
  pendingLocalChoices.set(key, mode)
  pinnedKeys.delete(key)
  if (mode === 'desktop') {
    pinnedKeys.add(key)
    trimOldestKeys(pinnedKeys)
  }
  const priorWrites = writes
  const persistNow = async (): Promise<void> => {
    try {
      const latestRaw = await AsyncStorage.getItem(TERMINAL_DISPLAY_MODES_STORAGE_KEY)
      const snapshot = new Map(pendingLocalChoices)
      adoptStoredKeys(latestRaw, snapshot)
      hydrated = true
      await persistMirrored(TERMINAL_DISPLAY_MODES_STORAGE_KEY, JSON.stringify([...pinnedKeys]))
      for (const [writtenKey, writtenMode] of snapshot) {
        if (pendingLocalChoices.get(writtenKey) === writtenMode) {
          pendingLocalChoices.delete(writtenKey)
        }
      }
    } catch {
      // Degrade cleanly to in-memory state when storage is unavailable or refused.
    }
  }
  const nextWrite = (
    hydrated ? priorWrites : ensureTerminalDisplayModesLoaded().then(() => priorWrites)
  ).then(persistNow)
  writes = nextWrite.catch(() => undefined)
  return writes
}

export function clearTerminalDisplayModePreferences(): void {
  hydrated = false
  lastAdoptedShellRaw = undefined
  writes = Promise.resolve()
  initialHydration = null
  pinnedKeys.clear()
  pendingLocalChoices.clear()
}
