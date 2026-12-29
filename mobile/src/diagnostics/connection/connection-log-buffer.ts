import type { ConnectionLogEntry } from './connection-log-types'
import { redactConnectionLogEntry } from '../connection-log-redaction'

// Keep bounded per-host diagnostics across client swaps/provider remounts so reconnect failures remain inspectable.
const MAX_ENTRIES_PER_HOST = 200
// Delay the single retry; storage that just failed is unlikely to recover in the same tick.
const PERSISTENCE_RETRY_DELAY_MS = 200
// A retry loop repeats the same few lines; fold a repeat found this far back into one counted entry.
const REPEAT_SCAN_ENTRIES = 6
// A fold changes only a count and time, so save it at most this often; background flush saves the rest.
const REPEAT_PERSIST_INTERVAL_MS = 5 * 60_000

// Compare only the heads of the two streams. A clock reset must never reorder either log.
export function mergeConnectionHistory(
  host: readonly ConnectionLogEntry[],
  app: readonly ConnectionLogEntry[]
): ConnectionLogEntry[] {
  const merged: ConnectionLogEntry[] = []
  let next = 0
  for (const entry of host) {
    while (next < app.length && app[next]!.ts < entry.ts) {
      merged.push(app[next++]!)
    }
    merged.push(entry)
  }
  return merged.concat(app.slice(next))
}

const repeatKey = (entry: ConnectionLogEntry): string =>
  JSON.stringify([
    entry.level,
    entry.code,
    entry.path,
    entry.verificationProbe,
    entry.message,
    entry.detail,
    entry.relayCloseCode,
    entry.relayCredentialRejected,
    entry.closedDuring
  ])

// A success or new client session ends an episode, so repeats never fold across one.
function foldRepeat(entries: ConnectionLogEntry[], entry: ConnectionLogEntry): boolean {
  const key = repeatKey(entry)
  for (let i = entries.length - 1; i >= Math.max(0, entries.length - REPEAT_SCAN_ENTRIES); i--) {
    const prior = entries[i]!
    if (prior.level === 'success' || prior.code === 'client-session-started') {
      return false
    }
    if (repeatKey(prior) === key) {
      entries.splice(i, 1)
      entries.push({
        ...prior,
        ts: entry.ts,
        firstTs: prior.firstTs ?? prior.ts,
        repeatCount: (prior.repeatCount ?? 1) + 1
      })
      return true
    }
  }
  return false
}

export type ConnectionLogStore = {
  append: (hostId: string, entry: ConnectionLogEntry) => void
  /** Drops and persists empty history; later appends for the removed host are ignored. */
  discard: (hostId: string) => Promise<void>
  flush: () => Promise<void>
  get: (hostId: string) => readonly ConnectionLogEntry[]
  hydrate: (hostId: string) => Promise<void>
  subscribe: (hostId: string, listener: () => void) => () => void
}

export type ConnectionLogPersistence = {
  load: (hostId: string) => Promise<readonly ConnectionLogEntry[]>
  save: (hostId: string, entries: readonly ConnectionLogEntry[]) => Promise<void>
}

export function createConnectionLogStore(
  maxEntriesPerHost: number = MAX_ENTRIES_PER_HOST,
  persistence?: ConnectionLogPersistence
): ConnectionLogStore {
  const entriesByHost = new Map<string, ConnectionLogEntry[]>()
  const listenersByHost = new Map<string, Set<() => void>>()
  const hydratedHosts = new Set<string>()
  const hydrationFailedHosts = new Set<string>()
  // Removed host ids are never reused, so late events from closing clients must not recreate history.
  const discardedHosts = new Set<string>()
  const hydrationByHost = new Map<string, Promise<void>>()
  const activeSaveByHost = new Map<string, Promise<void>>()
  const dirtyHosts = new Set<string>()
  const repeatPersistTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const persistenceRevisionByHost = new Map<
    string,
    { snapshot: readonly ConnectionLogEntry[]; retried: boolean; saved: boolean }
  >()
  // Cache snapshot identities until append; useSyncExternalStore would otherwise rerender indefinitely.
  const snapshotByHost = new Map<string, readonly ConnectionLogEntry[]>()
  const EMPTY: readonly ConnectionLogEntry[] = []

  const trim = (entries: ConnectionLogEntry[]): void => {
    if (entries.length > maxEntriesPerHost) {
      entries.splice(0, entries.length - maxEntriesPerHost)
    }
  }

  const notify = (hostId: string): void => {
    snapshotByHost.delete(hostId)
    persistenceRevisionByHost.delete(hostId)
    const listeners = listenersByHost.get(hostId)
    if (listeners) {
      for (const listener of listeners) {
        listener()
      }
    }
  }

  // Retain only the in-flight and latest snapshots per host so slow storage cannot queue an array per append.
  const runSaveLoop = async (hostId: string, storage: ConnectionLogPersistence): Promise<void> => {
    try {
      // Yield once so a synchronous append burst collapses into a single write.
      await Promise.resolve()
      while (dirtyHosts.delete(hostId)) {
        const revision = persistenceRevisionByHost.get(hostId)
        if (!revision || revision.saved) {
          return
        }
        try {
          await storage.save(hostId, revision.snapshot)
          revision.saved = true
        } catch {
          // Retry each snapshot once unless a newer one already includes its entries.
          if (!revision.retried && !dirtyHosts.has(hostId)) {
            revision.retried = true
            setTimeout(() => persist(hostId), PERSISTENCE_RETRY_DELAY_MS)
          }
        }
      }
    } finally {
      activeSaveByHost.delete(hostId)
    }
  }

  const persist = (hostId: string): void => {
    if (!persistence || !hydratedHosts.has(hostId)) {
      return
    }
    let revision = persistenceRevisionByHost.get(hostId)
    if (!revision) {
      revision = {
        snapshot: [...(entriesByHost.get(hostId) ?? [])],
        retried: false,
        saved: false
      }
      persistenceRevisionByHost.set(hostId, revision)
    }
    if (revision.saved) {
      return
    }
    dirtyHosts.add(hostId)
    if (activeSaveByHost.has(hostId)) {
      return
    }
    activeSaveByHost.set(hostId, runSaveLoop(hostId, persistence))
  }

  const cancelRepeatPersist = (hostId: string): void => {
    const timer = repeatPersistTimers.get(hostId)
    if (timer) {
      clearTimeout(timer)
      repeatPersistTimers.delete(hostId)
    }
  }

  const persistRepeatLater = (hostId: string): void => {
    if (!persistence || repeatPersistTimers.has(hostId)) {
      return
    }
    repeatPersistTimers.set(
      hostId,
      setTimeout(() => {
        repeatPersistTimers.delete(hostId)
        persist(hostId)
      }, REPEAT_PERSIST_INTERVAL_MS)
    )
  }

  // Drain then retry once so a quiet log can persist its final failure before the OS kills the app.
  const flushHost = async (hostId: string): Promise<void> => {
    for (let pass = 0; pass < 2; pass++) {
      persist(hostId)
      const active = activeSaveByHost.get(hostId)
      if (!active) {
        return
      }
      await active
      if (persistenceRevisionByHost.get(hostId)?.saved === true) {
        return
      }
    }
  }

  const hydrateHost = async (hostId: string, retryAfterFailure: boolean): Promise<void> => {
    if (!persistence || hydratedHosts.has(hostId)) {
      return
    }
    const existing = hydrationByHost.get(hostId)
    if (existing) {
      return existing
    }
    if (!retryAfterFailure && hydrationFailedHosts.has(hostId)) {
      return
    }
    const pending = persistence
      .load(hostId)
      .then((stored) => {
        if (hydratedHosts.has(hostId)) {
          return
        }
        const live = entriesByHost.get(hostId) ?? []
        const seen = new Set<string>()
        const merged: ConnectionLogEntry[] = []
        for (const entry of [...stored, ...live]) {
          const redacted = redactConnectionLogEntry(entry)
          const fingerprint = JSON.stringify(redacted)
          if (!seen.has(fingerprint)) {
            seen.add(fingerprint)
            merged.push(redacted)
          }
        }
        trim(merged)
        entriesByHost.set(hostId, merged)
        hydratedHosts.add(hostId)
        hydrationFailedHosts.delete(hostId)
        notify(hostId)
        persist(hostId)
      })
      .catch((error: unknown) => {
        hydrationFailedHosts.add(hostId)
        throw error
      })
      .finally(() => hydrationByHost.delete(hostId))
    hydrationByHost.set(hostId, pending)
    return pending
  }

  return {
    append(hostId, entry) {
      if (discardedHosts.has(hostId)) {
        return
      }
      let entries = entriesByHost.get(hostId)
      if (!entries) {
        entries = []
        entriesByHost.set(hostId, entries)
      }
      const redacted = redactConnectionLogEntry(entry)
      const folded = foldRepeat(entries, redacted)
      if (!folded) {
        entries.push(redacted)
        trim(entries)
      }
      notify(hostId)
      // notify() dropped the revision a queued save would write, so a pending distinct entry saves now.
      if (folded && !dirtyHosts.has(hostId)) {
        persistRepeatLater(hostId)
        return
      }
      cancelRepeatPersist(hostId)
      void hydrateHost(hostId, false)
        .then(() => persist(hostId))
        .catch(() => {})
    },

    async discard(hostId) {
      cancelRepeatPersist(hostId)
      discardedHosts.add(hostId)
      entriesByHost.delete(hostId)
      hydratedHosts.add(hostId)
      hydrationFailedHosts.delete(hostId)
      notify(hostId)
      await flushHost(hostId)
    },

    flush: async () => {
      for (const hostId of repeatPersistTimers.keys()) {
        cancelRepeatPersist(hostId)
      }
      await Promise.all([...entriesByHost.keys()].map((hostId) => flushHost(hostId)))
    },

    get(hostId) {
      const cached = snapshotByHost.get(hostId)
      if (cached) {
        return cached
      }
      const entries = entriesByHost.get(hostId)
      if (!entries || entries.length === 0) {
        return EMPTY
      }
      const snapshot = Object.freeze([...entries])
      snapshotByHost.set(hostId, snapshot)
      return snapshot
    },

    hydrate: (hostId) => hydrateHost(hostId, true),

    subscribe(hostId, listener) {
      let listeners = listenersByHost.get(hostId)
      if (!listeners) {
        listeners = new Set()
        listenersByHost.set(hostId, listeners)
      }
      listeners.add(listener)
      return () => {
        const set = listenersByHost.get(hostId)
        if (!set) {
          return
        }
        set.delete(listener)
        if (set.size === 0) {
          listenersByHost.delete(hostId)
        }
      }
    }
  }
}
