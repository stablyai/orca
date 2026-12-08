import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { closedBotGroupThreadsStorageKey } from '../mobile-web-shell/page-storage/page-storage-keys'
import { persistMirrored, readMirroredKeyOrStore } from '../storage/mirrored-storage-keys'
import {
  applyClosedThreadChange,
  applyPendingClosedThreadChanges,
  closedBotGroupThreadsScope,
  parseClosedBotGroupThreads,
  serializeClosedBotGroupThreads,
  type ClosedBotGroupThreadsRecord,
  type PendingClosedThreadChange
} from './closed-bot-group-threads-codec'

export type ClosedBotGroupThreadsStorage = {
  getItem: (key: string) => Promise<string | null>
  setItem: (key: string, value: string) => Promise<void>
  removeItem: (key: string) => Promise<void>
}

export type ClosedThreadsSnapshot = {
  loaded: boolean
  memoryOnly: boolean
  record: ClosedBotGroupThreadsRecord
}

const INITIAL_SNAPSHOT: ClosedThreadsSnapshot = {
  loaded: false,
  memoryOnly: false,
  record: {}
}

type ClosedThreadsKeyEntry = {
  key: string
  snapshot: ClosedThreadsSnapshot
  pending: PendingClosedThreadChange[]
  loadPromise: Promise<void> | null
  writeChain: Promise<void>
  inFlightOps: number
  listeners: Set<() => void>
}

function pendingActiveScope(pending: readonly PendingClosedThreadChange[]): string {
  for (let i = pending.length - 1; i >= 0; i -= 1) {
    if (pending[i]!.closed) {
      return pending[i]!.scope
    }
  }
  return pending.at(-1)?.scope ?? LOCAL_EXECUTION_HOST_ID
}

export function createClosedBotGroupThreadsStore(storage: ClosedBotGroupThreadsStorage) {
  const entries = new Map<string, ClosedThreadsKeyEntry>()

  function getOrCreateEntry(key: string): ClosedThreadsKeyEntry {
    let entry = entries.get(key)
    if (!entry) {
      entry = {
        key,
        snapshot: INITIAL_SNAPSHOT,
        pending: [],
        loadPromise: null,
        writeChain: Promise.resolve(),
        inFlightOps: 0,
        listeners: new Set()
      }
      entries.set(key, entry)
    }
    return entry
  }

  function notify(entry: ClosedThreadsKeyEntry): void {
    for (const listener of entry.listeners) {
      listener()
    }
  }

  function maybeEvict(entry: ClosedThreadsKeyEntry): void {
    if (
      entries.get(entry.key) === entry &&
      entry.listeners.size === 0 &&
      entry.loadPromise === null &&
      entry.inFlightOps === 0 &&
      entry.pending.length === 0 &&
      !(entry.snapshot.memoryOnly && Object.keys(entry.snapshot.record).length > 0)
    ) {
      entries.delete(entry.key)
    }
  }

  function writeRecord(
    key: string,
    record: ClosedBotGroupThreadsRecord,
    scope: string
  ): Promise<void> {
    const serialized = serializeClosedBotGroupThreads(record, scope)
    return serialized === null ? storage.removeItem(key) : storage.setItem(key, serialized)
  }

  function runQueued(
    entry: ClosedThreadsKeyEntry,
    task: () => Promise<void> | void
  ): Promise<void> {
    entry.inFlightOps += 1
    const next = entry.writeChain
      .then(task)
      .catch(() => {
        // Keep the in-memory state if persistence is unavailable on this shell.
      })
      .finally(() => {
        entry.inFlightOps -= 1
        maybeEvict(entry)
      })
    entry.writeChain = next
    return next
  }

  function ensureLoaded(entry: ClosedThreadsKeyEntry): Promise<void> {
    if (entry.snapshot.loaded || entry.loadPromise) {
      return entry.loadPromise ?? Promise.resolve()
    }
    const load = runQueued(entry, async () => {
      try {
        if (entry.snapshot.loaded) {
          return
        }
        let loadedRecord: ClosedBotGroupThreadsRecord = {}
        let memoryOnly = false
        try {
          loadedRecord = parseClosedBotGroupThreads(await storage.getItem(entry.key))
        } catch {
          // Any rejected read falls back to an empty memory-only set so saves never overwrite storage.
          memoryOnly = true
        }
        if (entry.snapshot.loaded) {
          return
        }
        const pending = entry.pending
        entry.pending = []
        const merged = applyPendingClosedThreadChanges(loadedRecord, pending)
        entry.snapshot = { loaded: true, memoryOnly, record: merged }
        notify(entry)
        if (!memoryOnly && merged !== loadedRecord) {
          await writeRecord(entry.key, entry.snapshot.record, pendingActiveScope(pending))
        }
      } finally {
        entry.loadPromise = null
      }
    })
    entry.loadPromise = load
    return load
  }

  function getSnapshot(key: string): ClosedThreadsSnapshot {
    return entries.get(key)?.snapshot ?? INITIAL_SNAPSHOT
  }

  function receiveStorage(key: string, raw: string | null): void {
    const entry = entries.get(key)
    if (entry) {
      const received = parseClosedBotGroupThreads(raw)
      const pending = entry.pending
      entry.pending = []
      const merged = applyPendingClosedThreadChanges(received, pending)
      entry.snapshot = { loaded: true, memoryOnly: false, record: merged }
      if (merged !== received) {
        void runQueued(entry, () =>
          writeRecord(key, entry.snapshot.record, pendingActiveScope(pending))
        )
      }
      notify(entry)
    }
  }

  function subscribe(key: string, listener: () => void): () => void {
    const entry = getOrCreateEntry(key)
    entry.listeners.add(listener)
    void ensureLoaded(entry)
    return () => {
      entry.listeners.delete(listener)
      maybeEvict(entry)
    }
  }

  function setClosed(key: string, scope: string, id: string, closed: boolean): void {
    const entry = getOrCreateEntry(key)
    const prev = entry.snapshot
    const nextRecord = applyClosedThreadChange(prev.record, scope, id, closed)
    if (!prev.loaded) {
      entry.pending = [...entry.pending, { scope, id, closed }]
      if (nextRecord !== prev.record) {
        entry.snapshot = { ...prev, record: nextRecord }
        notify(entry)
      }
      void ensureLoaded(entry)
      return
    }
    if (nextRecord === prev.record) {
      return
    }
    entry.snapshot = { ...prev, record: nextRecord }
    notify(entry)
    if (!prev.memoryOnly) {
      void runQueued(entry, () =>
        entry.snapshot.memoryOnly ? undefined : writeRecord(entry.key, entry.snapshot.record, scope)
      )
    }
  }

  function clearScope(key: string, scope: string): Promise<void> {
    const entry = getOrCreateEntry(key)
    return runQueued(entry, async () => {
      if (entry.snapshot.loaded) {
        if (scope in entry.snapshot.record) {
          const next: ClosedBotGroupThreadsRecord = { ...entry.snapshot.record }
          delete next[scope]
          entry.snapshot = { ...entry.snapshot, record: next }
          notify(entry)
          if (!entry.snapshot.memoryOnly) {
            await writeRecord(key, next, scope)
            return
          }
        } else if (!entry.snapshot.memoryOnly) {
          return
        }
      }
      const record = parseClosedBotGroupThreads(await storage.getItem(key))
      if (!(scope in record)) {
        return
      }
      delete record[scope]
      await writeRecord(key, record, scope)
    })
  }

  function whenIdle(key: string): Promise<void> {
    return entries.get(key)?.writeChain ?? Promise.resolve()
  }

  return { getSnapshot, subscribe, receiveStorage, setClosed, clearScope, whenIdle }
}

export const defaultClosedBotGroupThreadsStore = createClosedBotGroupThreadsStore({
  getItem: readMirroredKeyOrStore,
  setItem: persistMirrored,
  removeItem: (key) => persistMirrored(key, null)
})

export async function clearClosedBotGroupThreads(
  hostId: string,
  groupId: string,
  executionHost?: ExecutionHostId
): Promise<void> {
  const key = closedBotGroupThreadsStorageKey(hostId, groupId)
  const scope = closedBotGroupThreadsScope(executionHost)
  await defaultClosedBotGroupThreadsStore.clearScope(key, scope)
}
