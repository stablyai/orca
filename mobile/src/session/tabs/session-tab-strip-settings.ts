import AsyncStorage from '@react-native-async-storage/async-storage'
import { useEffect, useSyncExternalStore } from 'react'
import { useShellStorage } from '../../platform/shell-storage/shell-storage'
import { persistMirrored, subscribeMirroredKey } from '../../storage/mirrored-storage-keys'

/** How tall the top tab strip's tabs are. */
export type SessionTabStripSize = 'compact' | 'regular' | 'large'

/** Whether a landscape phone or tablet shows the session's tabs across its top bar, and how tall. */
export type SessionTabStripSettings = { shown: boolean; size: SessionTabStripSize }

export const SESSION_TAB_STRIP_KEY = 'orca:sessionTabStrip'
const DEFAULT_SETTINGS: SessionTabStripSettings = { shown: false, size: 'compact' }

function isSize(size: unknown): size is SessionTabStripSize {
  return size === 'compact' || size === 'regular' || size === 'large'
}

// Unknown or missing fields fall back one by one, so a newer build's value keeps what this one reads.
function parseSettings(raw: string | null): SessionTabStripSettings {
  let parsed: unknown = null
  try {
    parsed = raw === null ? null : JSON.parse(raw)
  } catch {
    return DEFAULT_SETTINGS
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return DEFAULT_SETTINGS
  }
  const shown = 'shown' in parsed && parsed.shown === true
  const size = 'size' in parsed && isSize(parsed.size) ? parsed.size : DEFAULT_SETTINGS.size
  return shown === DEFAULT_SETTINGS.shown && size === DEFAULT_SETTINGS.size
    ? DEFAULT_SETTINGS
    : { shown, size }
}

let settings: SessionTabStripSettings = DEFAULT_SETTINGS
// A change made while a read is in flight wins over that older read.
let changeCount = 0
let writes: Promise<void> = Promise.resolve()
const listeners = new Set<() => void>()

function adopt(next: SessionTabStripSettings): void {
  if (next.shown === settings.shown && next.size === settings.size) {
    return
  }
  settings = next
  for (const listener of listeners) {
    listener()
  }
}

/** Rereads storage; the page calls it when the app republishes storage after a Settings change. */
function reloadSessionTabStripSettings(): Promise<void> {
  const readAt = changeCount
  return writes
    .then(() => AsyncStorage.getItem(SESSION_TAB_STRIP_KEY))
    .then((raw) => {
      if (changeCount === readAt) {
        adopt(parseSettings(raw))
      }
    })
    .catch(() => undefined)
}

// A page's write lands in the app's mirror, which keeps Settings current; our own writes are already adopted.
subscribeMirroredKey(SESSION_TAB_STRIP_KEY, (raw, source) => {
  if (source === 'page') {
    changeCount += 1
    adopt(parseSettings(raw))
  }
})
// The first read; a change waits for it, so a partial change never merges onto the defaults.
const hydrated = reloadSessionTabStripSettings()

export function updateSessionTabStripSettings(
  change: Partial<SessionTabStripSettings>
): Promise<void> {
  // Queued so a slower earlier save cannot land after a newer one.
  writes = writes
    .then(() => hydrated)
    .then(() => {
      changeCount += 1
      const changed = changeCount
      const next = { ...settings, ...change }
      adopt(next)
      return persistMirrored(SESSION_TAB_STRIP_KEY, JSON.stringify(next)).catch(() => {
        if (changeCount === changed) {
          void reloadSessionTabStripSettings()
        }
      })
    })
  return writes
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useSessionTabStripSettings(): SessionTabStripSettings {
  return useSyncExternalStore(subscribe, () => settings)
}

/** For the session's bar: an open page rereads the setting each time the app republishes storage. */
export function useSessionTabStripSettingsFollowingShell(): SessionTabStripSettings {
  const shellStorage = useShellStorage()
  useEffect(() => {
    if (shellStorage !== null) {
      void reloadSessionTabStripSettings()
    }
  }, [shellStorage])
  return useSessionTabStripSettings()
}
