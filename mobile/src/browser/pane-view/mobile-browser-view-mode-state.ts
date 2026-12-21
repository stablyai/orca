import AsyncStorage from '@react-native-async-storage/async-storage'
import { useEffect, useSyncExternalStore } from 'react'
import { recomputeOn } from '../../hooks/recompute-on'
import { useShellStorage } from '../../platform/shell-storage/shell-storage'
import { persistMirrored, subscribeMirroredKey } from '../../storage/mirrored-storage-keys'
import type { MobileBrowserViewMode } from '../screencast/browser-screencast-request-parameters'

export const BROWSER_VIEW_MODES_STORAGE_KEY = 'orca:browserViewModes'
const BROWSER_VIEW_MODE_STATE_LIMIT = 40

const browserViewModeByPageKey = new Map<string, MobileBrowserViewMode>()
// Explicit toggles made before cold-start hydration finishes; merged on top of stored entries.
const pendingLocalChoices = new Map<string, MobileBrowserViewMode>()
// Pages this phone opened; kept apart so they never evict a page's explicit choice.
const phoneOpenedPageKeys = new Set<string>()

let storeVersion = 0
let changeCount = 0
let hydrated = false
let lastAdoptedShellRaw: string | null | undefined = undefined
let writes: Promise<void> = Promise.resolve()
let initialHydration: Promise<void> = Promise.resolve()
const listeners = new Set<() => void>()

function emitStoreChange(): void {
  storeVersion += 1
  for (const listener of listeners) {
    listener()
  }
}

function isViewMode(value: unknown): value is MobileBrowserViewMode {
  return value === 'web' || value === 'mobile'
}

export function parseStoredMobileBrowserViewModes(
  raw: string | null
): [string, MobileBrowserViewMode][] {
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
  const entries = new Map<string, MobileBrowserViewMode>()
  for (const item of parsed) {
    if (
      Array.isArray(item) &&
      typeof item[0] === 'string' &&
      item[0].length > 0 &&
      isViewMode(item[1])
    ) {
      entries.delete(item[0])
      entries.set(item[0], item[1])
    }
  }
  trimOldestKeys(entries)
  return Array.from(entries.entries())
}

function serializeStoredMobileBrowserViewModes(): string {
  return JSON.stringify(Array.from(browserViewModeByPageKey.entries()))
}

function adoptStoredViewModes(
  raw: string | null,
  overlay: Map<string, MobileBrowserViewMode> | null
): boolean {
  // Older native shells refuse writes to newly negotiated keys; an empty read must not wipe in-memory toggles.
  if (raw === null && browserViewModeByPageKey.size > 0) {
    return false
  }
  const parsed = parseStoredMobileBrowserViewModes(raw)
  const next = new Map<string, MobileBrowserViewMode>(parsed)
  if (overlay) {
    for (const [pageKey, mode] of overlay) {
      next.delete(pageKey)
      next.set(pageKey, mode)
    }
    trimOldestKeys(next)
  }
  if (mapsEqual(browserViewModeByPageKey, next)) {
    return false
  }
  browserViewModeByPageKey.clear()
  for (const [pageKey, mode] of next) {
    browserViewModeByPageKey.set(pageKey, mode)
  }
  emitStoreChange()
  return true
}

function mapsEqual(
  a: Map<string, MobileBrowserViewMode>,
  b: Map<string, MobileBrowserViewMode>
): boolean {
  if (a.size !== b.size) {
    return false
  }
  for (const [key, value] of a) {
    if (b.get(key) !== value) {
      return false
    }
  }
  return true
}

/** Rereads persisted per-page choices; called on startup and whenever the web shell republishes storage. */
export function reloadMobileBrowserViewModes(): Promise<void> {
  const readAt = changeCount
  const read = writes
    .then(() => AsyncStorage.getItem(BROWSER_VIEW_MODES_STORAGE_KEY))
    .then((raw) => {
      if (changeCount === readAt) {
        adoptStoredViewModes(raw, pendingLocalChoices.size > 0 ? pendingLocalChoices : null)
        hydrated = true
      } else if (!hydrated) {
        // Merge stored pages under local toggles made while the initial read was in flight.
        adoptStoredViewModes(raw, pendingLocalChoices.size > 0 ? pendingLocalChoices : null)
        hydrated = true
      }
    })
    .catch(() => {
      // Leave hydrated false on failed startup reads so a later save must read storage before writing.
    })
  if (!hydrated) {
    initialHydration = read
  }
  return read
}

subscribeMirroredKey(BROWSER_VIEW_MODES_STORAGE_KEY, (raw, source) => {
  if (source === 'page') {
    changeCount += 1
    adoptStoredViewModes(raw, pendingLocalChoices.size > 0 ? pendingLocalChoices : null)
    hydrated = true
  }
})

void reloadMobileBrowserViewModes()

export type InitialMobileBrowserViewModeOptions = {
  /** Wide/tablet canvases default to pane-sized desktop layout, even for tabs opened on the device. */
  isTablet?: boolean
  /** Synchronous web-shell storage snapshot for render-1 reads before async hydration commits. */
  storedRaw?: string | null
}

export function getInitialMobileBrowserViewMode(
  worktreeId: string,
  browserPageId: string | null,
  url = 'about:blank',
  options?: InitialMobileBrowserViewModeOptions
): MobileBrowserViewMode {
  const pageKey = makeBrowserViewModePageKey(worktreeId, browserPageId)
  if (!pageKey) {
    return options?.isTablet ? 'web' : defaultMobileBrowserViewMode(url)
  }
  const saved = browserViewModeByPageKey.get(pageKey)
  if (saved) {
    return saved
  }
  // Render-1 fallback before the first shell snapshot is adopted into the map; avoids JSON.parse on subsequent renders.
  if (lastAdoptedShellRaw === undefined && options?.storedRaw) {
    const fromShell = parseStoredMobileBrowserViewModes(options.storedRaw).find(
      ([key]) => key === pageKey
    )?.[1]
    if (fromShell) {
      return fromShell
    }
  }
  if (options?.isTablet) {
    return 'web'
  }
  return phoneOpenedPageKeys.has(pageKey) ? 'mobile' : defaultMobileBrowserViewMode(url)
}

/** A page the phone opened is read on the phone, so it starts at phone width. */
export function markPhoneOpenedBrowserPage(worktreeId: string, browserPageId: string): void {
  const pageKey = makeBrowserViewModePageKey(worktreeId, browserPageId)
  if (!pageKey) {
    return
  }
  phoneOpenedPageKeys.delete(pageKey)
  phoneOpenedPageKeys.add(pageKey)
  trimOldestKeys(phoneOpenedPageKeys)
}

export function unmarkPhoneOpenedBrowserPage(worktreeId: string, browserPageId: string): void {
  const pageKey = makeBrowserViewModePageKey(worktreeId, browserPageId)
  if (!pageKey) {
    return
  }
  phoneOpenedPageKeys.delete(pageKey)
}

function defaultMobileBrowserViewMode(url: string): MobileBrowserViewMode {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'file:' && /\.html?$/i.test(parsed.pathname) ? 'mobile' : 'web'
  } catch {
    return 'web'
  }
}

export function saveMobileBrowserViewMode(
  worktreeId: string,
  browserPageId: string | null,
  viewMode: MobileBrowserViewMode
): Promise<void> {
  const pageKey = makeBrowserViewModePageKey(worktreeId, browserPageId)
  if (!pageKey) {
    return Promise.resolve()
  }
  changeCount += 1
  pendingLocalChoices.delete(pageKey)
  pendingLocalChoices.set(pageKey, viewMode)
  browserViewModeByPageKey.delete(pageKey)
  browserViewModeByPageKey.set(pageKey, viewMode)
  trimOldestKeys(browserViewModeByPageKey)
  emitStoreChange()
  const priorWrites = writes
  const persistNow = async (): Promise<void> => {
    // Re-read storage before writing so failed startup reads or other WebView documents' saves are never overwritten.
    const latestRaw = await AsyncStorage.getItem(BROWSER_VIEW_MODES_STORAGE_KEY)
    const snapshot = new Map(pendingLocalChoices)
    adoptStoredViewModes(latestRaw, snapshot)
    hydrated = true
    await persistMirrored(BROWSER_VIEW_MODES_STORAGE_KEY, serializeStoredMobileBrowserViewModes())
    for (const [key, writtenMode] of snapshot) {
      if (pendingLocalChoices.get(key) === writtenMode) {
        pendingLocalChoices.delete(key)
      }
    }
  }
  const nextWrite = (hydrated ? priorWrites : initialHydration.then(() => priorWrites)).then(
    persistNow
  )
  writes = nextWrite.catch(() => undefined)
  return writes
}

function subscribeMobileBrowserViewModes(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Adopts a web-shell storage snapshot once per distinct raw value so remounts and settings refreshes never revert local toggles. */
export function adoptShellBrowserViewModesSnapshot(shellRaw: string | null): void {
  if (shellRaw === lastAdoptedShellRaw) {
    return
  }
  const isFirstShellAdopt = lastAdoptedShellRaw === undefined
  lastAdoptedShellRaw = shellRaw
  changeCount += 1
  // On first shell adoption, preserve any in-memory toggles made before the first pane effect ran.
  const overlay =
    isFirstShellAdopt && browserViewModeByPageKey.size > 0
      ? new Map(browserViewModeByPageKey)
      : pendingLocalChoices.size > 0
        ? pendingLocalChoices
        : null
  const changed = adoptStoredViewModes(shellRaw, overlay)
  hydrated = true
  if (isFirstShellAdopt && !changed) {
    emitStoreChange()
  }
}

/** Reads the active view mode reactively, staying synced with async hydration and shell storage refreshes. */
export function useMobileBrowserViewMode(
  worktreeId: string,
  browserPageId: string | null,
  url: string,
  isTablet: boolean
): MobileBrowserViewMode {
  const shellStorage = useShellStorage()
  const shellRaw = shellStorage?.[BROWSER_VIEW_MODES_STORAGE_KEY] ?? null
  useEffect(() => {
    if (shellStorage !== null) {
      adoptShellBrowserViewModesSnapshot(shellRaw)
    }
  }, [shellRaw, shellStorage])
  const version = useSyncExternalStore(
    subscribeMobileBrowserViewModes,
    () => storeVersion,
    () => storeVersion
  )
  return recomputeOn([version], () =>
    getInitialMobileBrowserViewMode(worktreeId, browserPageId, url, {
      isTablet,
      storedRaw: shellRaw
    })
  )
}

function trimOldestKeys(keys: Map<string, unknown> | Set<string>): void {
  while (keys.size > BROWSER_VIEW_MODE_STATE_LIMIT) {
    const oldestKey = keys.keys().next().value
    if (typeof oldestKey !== 'string') {
      break
    }
    keys.delete(oldestKey)
  }
}

export function clearMobileBrowserViewModeState(): void {
  changeCount += 1
  hydrated = false
  lastAdoptedShellRaw = undefined
  writes = Promise.resolve()
  initialHydration = Promise.resolve()
  browserViewModeByPageKey.clear()
  pendingLocalChoices.clear()
  phoneOpenedPageKeys.clear()
  emitStoreChange()
}

function makeBrowserViewModePageKey(
  worktreeId: string,
  browserPageId: string | null
): string | null {
  return browserPageId ? `${worktreeId}:${browserPageId}` : null
}
