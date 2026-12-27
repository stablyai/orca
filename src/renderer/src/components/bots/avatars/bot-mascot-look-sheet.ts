// Per-URL retry/backoff coordinator for live staged outfit <img> elements: accepts at most one error
// per attemptId, shares pending backoff timers across subscribers, recovers on `online`, resets the
// failure budget only when a live stage promotes, and releases idle entries when subscribers hit 0.
import { useCallback, useSyncExternalStore } from 'react'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

type SheetRetryPhase = 'active' | 'backoff' | 'exhausted'

type SheetRetryEntry = {
  url: string
  phase: SheetRetryPhase
  attemptId: number
  failures: number
  reconnectQueued: boolean
  retryTimer: ReturnType<typeof setTimeout> | null
  listeners: Set<() => void>
}

const MAX_SHEET_RETRIES = 3
const FIRST_RETRY_MS = 250

const sheetEntries = new Map<string, SheetRetryEntry>()
let onlineListening = false

function notifyEntry(entry: SheetRetryEntry): void {
  for (const listener of entry.listeners) {
    listener()
  }
}

function clearRetryTimer(entry: SheetRetryEntry): void {
  if (entry.retryTimer !== null) {
    clearTimeout(entry.retryTimer)
    entry.retryTimer = null
  }
}

function activateNextAttempt(entry: SheetRetryEntry, resetFailures: boolean): void {
  clearRetryTimer(entry)
  entry.reconnectQueued = false
  if (resetFailures) {
    entry.failures = 0
  }
  entry.attemptId += 1
  entry.phase = 'active'
  notifyEntry(entry)
}

function handleOnline(): void {
  for (const entry of sheetEntries.values()) {
    if (entry.phase === 'active') {
      // Network returned while a live attempt is in flight; grant a fresh retry cycle if it fails.
      entry.reconnectQueued = true
    } else if (entry.listeners.size === 0) {
      // Drop idle backoff/exhausted entries so an incoming subscriber starts a fresh active attempt.
      clearRetryTimer(entry)
      entry.reconnectQueued = false
      sheetEntries.delete(entry.url)
    } else {
      activateNextAttempt(entry, true)
    }
  }
  syncOnlineListener()
}

function syncOnlineListener(): void {
  if (typeof window === 'undefined') {
    return
  }
  const want = sheetEntries.size > 0
  if (want && !onlineListening) {
    window.addEventListener('online', handleOnline)
    onlineListening = true
  } else if (!want && onlineListening) {
    window.removeEventListener('online', handleOnline)
    onlineListening = false
  }
}

function scheduleReleaseIfIdle(entry: SheetRetryEntry): void {
  if (entry.listeners.size > 0) {
    return
  }
  // Defer cleanup across synchronous primary->fallback handoffs so attemptId survives resubscription.
  queueMicrotask(() => {
    if (entry.listeners.size > 0 || sheetEntries.get(entry.url) !== entry) {
      return
    }
    clearRetryTimer(entry)
    entry.reconnectQueued = false
    sheetEntries.delete(entry.url)
    syncOnlineListener()
  })
}

function scheduleNextAttempt(
  entry: SheetRetryEntry,
  delayMs: number,
  resetFailures: boolean
): void {
  clearRetryTimer(entry)
  entry.phase = 'backoff'
  entry.retryTimer = setTimeout(() => {
    entry.retryTimer = null
    if (sheetEntries.get(entry.url) !== entry) {
      return
    }
    if (entry.listeners.size === 0) {
      entry.reconnectQueued = false
      sheetEntries.delete(entry.url)
      syncOnlineListener()
      return
    }
    if (entry.phase === 'backoff') {
      activateNextAttempt(entry, resetFailures)
    }
  }, delayMs)
}

/** Records at most one failure for `attemptId`, scheduling bounded exponential backoff shared by all subscribers. */
export function reportOutfitSheetError(url: string, attemptId: number): void {
  const entry = sheetEntries.get(url)
  if (!entry || entry.phase !== 'active' || entry.attemptId !== attemptId) {
    return
  }
  if (entry.reconnectQueued && entry.listeners.size > 0) {
    // Reconnect happened while this attempt was in flight; cycle through backoff so failed <img> nodes remount.
    entry.reconnectQueued = false
    entry.failures = 0
    scheduleNextAttempt(entry, 0, true)
    notifyEntry(entry)
    return
  }
  entry.failures += 1
  if (entry.listeners.size > 0 && entry.failures <= MAX_SHEET_RETRIES) {
    scheduleNextAttempt(entry, FIRST_RETRY_MS * 2 ** (entry.failures - 1), false)
  } else {
    clearRetryTimer(entry)
    entry.phase = 'exhausted'
  }
  notifyEntry(entry)
}

/** Resets the failure budget once a live stage using `attemptId` actually promotes. */
export function reportOutfitSheetPromoted(url: string, attemptId: number): void {
  const entry = sheetEntries.get(url)
  if (entry && entry.attemptId === attemptId && entry.phase === 'active') {
    entry.failures = 0
    entry.reconnectQueued = false
  }
}

/** Records a failure for a standalone mascot base/rim asset, creating a shared backoff entry on
 *  initial load failure or delegating retry failures to the active attempt coordinator. */
export function reportMascotAssetError(url: string, attemptId: number | null): void {
  if (attemptId !== null) {
    reportOutfitSheetError(url, attemptId)
    return
  }
  if (sheetEntries.has(url)) {
    return
  }
  const entry: SheetRetryEntry = {
    url,
    phase: 'backoff',
    attemptId: 1,
    failures: 1,
    reconnectQueued: false,
    retryTimer: null,
    listeners: new Set()
  }
  sheetEntries.set(url, entry)
  syncOnlineListener()
  scheduleNextAttempt(entry, FIRST_RETRY_MS, false)
}

/** Notifies peers that a standalone mascot base/rim asset loaded cleanly, immediately remounting
 *  any failed subscribers waiting in backoff or exhausted states. */
export function reportMascotAssetLoaded(url: string): void {
  const entry = sheetEntries.get(url)
  if (!entry) {
    return
  }
  if (entry.listeners.size === 0) {
    clearRetryTimer(entry)
    entry.reconnectQueued = false
    sheetEntries.delete(url)
    syncOnlineListener()
    return
  }
  entry.failures = 0
  if (entry.phase === 'active') {
    // If another subscriber's in-flight attempt fails after this peer succeeded, retry immediately.
    entry.reconnectQueued = true
  } else {
    activateNextAttempt(entry, true)
  }
}

const NO_ATTEMPT = (): number | null => null

/** Returns: `null` when `url` is null; `0` before the entry subscribes (do not stage yet, not failed);
 *  `attemptId >= 1` while active; `-1` while in backoff/exhausted (failed, eligible for fallback). */
export function useOutfitSheetAttempt(
  url: string | null,
  subscriber: 'sheet' | 'failed-asset' = 'sheet'
): number | null {
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!url) {
        return () => {}
      }
      let entry = sheetEntries.get(url)
      if (!entry) {
        entry = {
          url,
          phase: 'active',
          attemptId: 1,
          failures: 0,
          reconnectQueued: false,
          retryTimer: null,
          listeners: new Set()
        }
        sheetEntries.set(url, entry)
        syncOnlineListener()
      }
      entry.listeners.add(listener)
      // A base or rim has already tried this URL before subscribing.
      if (entry.phase === 'exhausted' && subscriber === 'sheet') {
        activateNextAttempt(entry, true)
      }
      return () => {
        entry.listeners.delete(listener)
        scheduleReleaseIfIdle(entry)
      }
    },
    [url, subscriber]
  )
  const getSnapshot = useCallback(() => {
    if (!url) {
      return null
    }
    const entry = sheetEntries.get(url)
    if (!entry) {
      return 0
    }
    return entry.phase === 'active' ? entry.attemptId : -1
  }, [url])
  return useSyncExternalStore(
    url ? subscribe : subscribeToNothing,
    url ? getSnapshot : NO_ATTEMPT,
    NO_ATTEMPT
  )
}
