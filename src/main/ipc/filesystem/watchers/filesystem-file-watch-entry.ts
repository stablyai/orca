import type { WebContents } from 'electron'
import { stat } from 'node:fs/promises'
import type { FileChangedPayload, FileWatchSnapshot } from '#shared/file-watch/file-watch-types'
import { subscribeViaWatcherProcess } from '../../../filesystem/watcher-process/parcel-watcher-process'
import type { WatcherProcessSubscription } from '../../../filesystem/watcher-process/parcel-watcher-process-subscription'
import { WATCHER_ROOT_DELETED } from '../../../filesystem/watcher-process/parcel-watcher-process-failure'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'

// A missing file has no handle to wait on; look again at this pace until it returns.
const MISSING_FILE_POLL_MS = 5_000

/** One window's view of a path; `onClosed` runs when the watch ends under it. */
export type FileWatchListener = {
  sender: WebContents
  filePath: string
  ids: Set<string>
  onClosed: () => void
}

/** One OS watch per real path, shared by every split and window that shows it. */
export type FileWatchEntry = {
  realPath: string
  listeners: Map<string, FileWatchListener>
  last: FileWatchSnapshot | null
  ready: Promise<void>
  controller: AbortController
  attempt: symbol | null
  subscription: WatcherProcessSubscription | null
  missingTimer?: ReturnType<typeof setTimeout>
  refreshing: Promise<void> | null
  refreshAgain: boolean
  refreshRebind: boolean
  closed: boolean
}

const entries = new Map<string, FileWatchEntry>()

/** Null when the path exists but cannot be read or is not a regular file. */
export async function readSnapshot(path: string): Promise<FileWatchSnapshot | null> {
  try {
    const entry = await stat(path, { bigint: true })
    if (!entry.isFile()) {
      return null
    }
    return {
      state: 'bound',
      // Volumes without inode ids fall back to birth time, which a rename-replace also changes.
      identity:
        entry.ino !== 0n ? `${entry.dev}:${entry.ino}` : `${entry.dev}:birth:${entry.birthtimeNs}`,
      stamp: `${entry.size}:${entry.mtimeNs}:${entry.ctimeNs}`
    }
  } catch (error) {
    return isDefinitiveAbsence(error) ? { state: 'missing' } : null
  }
}

function sameSnapshot(a: FileWatchSnapshot | null, b: FileWatchSnapshot | null): boolean {
  if (a?.state === 'bound' && b?.state === 'bound') {
    return a.identity === b.identity && a.stamp === b.stamp
  }
  return a?.state === b?.state
}

function sendToListeners(
  entry: FileWatchEntry,
  payload: Omit<FileChangedPayload, 'filePath' | 'watchIds'>
): void {
  for (const listener of entry.listeners.values()) {
    if (!listener.sender.isDestroyed()) {
      const message: FileChangedPayload = {
        ...payload,
        filePath: listener.filePath,
        watchIds: [...listener.ids]
      }
      listener.sender.send('fs:fileChanged', message)
    }
  }
}

/** The first look is the acquire reply, not an event. */
function publish(entry: FileWatchEntry, snapshot: FileWatchSnapshot): void {
  if (entry.closed || sameSnapshot(entry.last, snapshot)) {
    return
  }
  const previous = entry.last
  entry.last = snapshot
  if (previous) {
    sendToListeners(entry, { kind: snapshot.state === 'missing' ? 'delete' : 'update', snapshot })
  }
}

function refresh(entry: FileWatchEntry, rebind = false): Promise<void> {
  entry.refreshRebind ||= rebind
  if (entry.refreshing) {
    entry.refreshAgain = true
    return entry.refreshing
  }
  entry.refreshing = (async () => {
    do {
      const checkRebind = entry.refreshRebind
      entry.refreshAgain = entry.refreshRebind = false
      const snapshot = await readSnapshot(entry.realPath)
      if (entry.closed) {
        return
      }
      if (
        checkRebind &&
        entry.last &&
        snapshot &&
        (snapshot.state === 'missing' ||
          (entry.last.state === 'bound' && snapshot.identity !== entry.last.identity))
      ) {
        void entry.subscription?.unsubscribe().catch(() => undefined)
        entry.subscription = null
        void handleWatchEnd(entry, new Error(WATCHER_ROOT_DELETED))
        return
      }
      if (snapshot) {
        publish(entry, snapshot)
      } else {
        closeFileWatchEntry(entry, entry.last !== null)
      }
    } while (entry.refreshAgain && !entry.closed)
  })().finally(() => {
    entry.refreshing = null
  })
  return entry.refreshing
}

function pollWhileMissing(entry: FileWatchEntry): void {
  const attempt = entry.attempt
  clearTimeout(entry.missingTimer)
  entry.missingTimer = setTimeout(() => {
    entry.missingTimer = undefined
    void readSnapshot(entry.realPath).then((snapshot) => {
      if (entry.closed || entry.attempt !== attempt) {
        return
      }
      if (snapshot?.state === 'bound') {
        void subscribe(entry)
      } else if (snapshot?.state === 'missing') {
        pollWhileMissing(entry)
      } else {
        closeFileWatchEntry(entry, entry.last !== null)
      }
    })
  }, MISSING_FILE_POLL_MS)
  entry.missingTimer.unref?.()
}

async function handleWatchEnd(entry: FileWatchEntry, error: Error): Promise<void> {
  const attempt = Symbol(entry.realPath)
  entry.attempt = attempt
  entry.subscription = null
  clearTimeout(entry.missingTimer)
  const snapshot = await readSnapshot(entry.realPath)
  if (entry.closed || entry.attempt !== attempt) {
    return
  }
  if (snapshot?.state === 'missing') {
    publish(entry, snapshot)
    pollWhileMissing(entry)
  } else if (snapshot && error.message === WATCHER_ROOT_DELETED) {
    // Recreated before this look: watch the new file.
    await subscribe(entry)
  } else {
    closeFileWatchEntry(entry, entry.last !== null)
  }
}

function subscribe(entry: FileWatchEntry): Promise<void> {
  const attempt = Symbol(entry.realPath)
  entry.attempt = attempt
  const current = (): boolean => !entry.closed && entry.attempt === attempt
  return subscribeViaWatcherProcess(
    entry.realPath,
    () => {
      if (current()) {
        void refresh(entry)
      }
    },
    { mode: 'file' },
    {
      signal: entry.controller.signal,
      // A replaced helper replays the watch but not the writes it missed.
      onInterruption: () => {
        if (current()) {
          void refresh(entry)
        }
      },
      // The helper asks for a look while OS events are stalled, and once when they return.
      onOverflow: () => {
        if (current()) {
          void refresh(entry, true)
        }
      },
      onTerminalError: (error) => {
        if (current()) {
          void handleWatchEnd(entry, error)
        }
      }
    }
  ).then(
    async (subscription) => {
      if (!current()) {
        await subscription.unsubscribe().catch(() => undefined)
        return
      }
      entry.subscription = subscription
      // Look only once armed so a write before the watch existed still shows.
      await refresh(entry)
      if (!entry.last) {
        closeFileWatchEntry(entry, false)
      }
    },
    (error: unknown) =>
      current()
        ? handleWatchEnd(entry, error instanceof Error ? error : new Error(String(error)))
        : undefined
  )
}

export function closeFileWatchEntry(entry: FileWatchEntry, notify: boolean): void {
  if (entry.closed) {
    return
  }
  if (notify) {
    sendToListeners(entry, { kind: 'unavailable' })
  }
  entry.closed = true
  if (entries.get(entry.realPath) === entry) {
    entries.delete(entry.realPath)
  }
  clearTimeout(entry.missingTimer)
  entry.controller.abort()
  void entry.subscription?.unsubscribe().catch(() => undefined)
  entry.subscription = null
  const listeners = [...entry.listeners.values()]
  entry.listeners.clear()
  for (const listener of listeners) {
    listener.onClosed()
  }
}

export function acquireFileWatchEntry(realPath: string): FileWatchEntry {
  const existing = entries.get(realPath)
  if (existing) {
    return existing
  }
  const entry: FileWatchEntry = {
    realPath,
    listeners: new Map(),
    last: null,
    ready: Promise.resolve(),
    controller: new AbortController(),
    attempt: null,
    subscription: null,
    refreshing: null,
    refreshAgain: false,
    refreshRebind: false,
    closed: false
  }
  entries.set(realPath, entry)
  entry.ready = subscribe(entry)
  return entry
}

export function closeAllFileWatchEntries(): void {
  for (const entry of entries.values()) {
    closeFileWatchEntry(entry, false)
  }
}

/** Test-only: OS watches held for files. */
export function getFileWatchCount(): number {
  return entries.size
}
