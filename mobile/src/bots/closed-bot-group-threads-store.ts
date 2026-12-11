import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { closedBotGroupThreadsStorageKey } from '../mobile-web-shell/page-storage/page-storage-keys'
import {
  createDefaultClosedBotGroupThreadsBackend,
  type ClosedBotGroupThreadsBackend,
  type ClosedBotGroupThreadsReadResult,
  type ClosedBotGroupThreadsWriteOptions
} from './closed-bot-group-threads-backend'
import {
  applyClosedThreadChange,
  applyPendingClosedThreadChanges,
  closedBotGroupThreadsScope,
  removeClosedThreadScope,
  type ClosedBotGroupThreadsRecord,
  type PendingClosedThreadChange
} from './closed-bot-group-threads-codec'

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

// Cooldown between retries after an unavailable read or failed write so bursts never spam failing IPC calls.
export const CLOSED_BOT_GROUP_THREADS_RETRY_COOLDOWN_MS = 10_000

type ClosedThreadsKeyEntry = {
  key: string
  snapshot: ClosedThreadsSnapshot
  pending: PendingClosedThreadChange[]
  loadPromise: Promise<void> | null
  retryReadAt: number
  retryWriteAt: number
  writeChain: Promise<void>
  inFlightOps: number
  writeQueued: boolean
  pendingWriteScope: string
  unpersisted: boolean
  hasStoredRow: boolean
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

export function createClosedBotGroupThreadsStore(
  backend: ClosedBotGroupThreadsBackend,
  options: { now?: () => number } = {}
) {
  const now = options.now ?? Date.now
  const entries = new Map<string, ClosedThreadsKeyEntry>()
  const readSafe = (key: string): Promise<ClosedBotGroupThreadsReadResult> =>
    backend.read(key).catch(() => ({ ok: false }))
  const hasClosed = (record: ClosedBotGroupThreadsRecord): boolean => Object.keys(record).length > 0

  function getOrCreateEntry(key: string): ClosedThreadsKeyEntry {
    let entry = entries.get(key)
    if (!entry) {
      entry = {
        key,
        snapshot: INITIAL_SNAPSHOT,
        pending: [],
        loadPromise: null,
        retryReadAt: 0,
        retryWriteAt: 0,
        writeChain: Promise.resolve(),
        inFlightOps: 0,
        writeQueued: false,
        pendingWriteScope: LOCAL_EXECUTION_HOST_ID,
        unpersisted: false,
        hasStoredRow: false,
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
      !entry.writeQueued &&
      !entry.unpersisted &&
      !(entry.snapshot.memoryOnly && hasClosed(entry.snapshot.record))
    ) {
      entries.delete(entry.key)
    }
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

  async function persistSnapshot(
    entry: ClosedThreadsKeyEntry,
    record: ClosedBotGroupThreadsRecord,
    scope: string,
    writeOptions?: ClosedBotGroupThreadsWriteOptions,
    retainOnFailure = true
  ): Promise<boolean> {
    if (await backend.write(entry.key, record, scope, writeOptions).catch(() => false)) {
      entry.retryWriteAt = 0
      entry.hasStoredRow = !(writeOptions?.deletingGroup === true && !hasClosed(record))
      if (entry.snapshot.record === record) {
        entry.unpersisted = false
      }
      return true
    }
    if (retainOnFailure) {
      entry.unpersisted = true
      entry.retryWriteAt = now() + CLOSED_BOT_GROUP_THREADS_RETRY_COOLDOWN_MS
    }
    console.warn('[closed-bot-group-threads] persist failed; kept in memory', entry.key)
    return false
  }

  function scheduleWrite(entry: ClosedThreadsKeyEntry, scope: string): void {
    entry.pendingWriteScope = scope
    if (!entry.writeQueued) {
      entry.writeQueued = true
      void runQueued(entry, async () => {
        entry.writeQueued = false
        if (!entry.snapshot.memoryOnly) {
          await persistSnapshot(entry, entry.snapshot.record, entry.pendingWriteScope)
        }
      })
    }
  }

  function ensureLoaded(entry: ClosedThreadsKeyEntry, force = false): Promise<void> {
    if (
      entry.loadPromise ||
      (entry.snapshot.loaded && !entry.snapshot.memoryOnly) ||
      (entry.snapshot.memoryOnly && !force && now() < entry.retryReadAt)
    ) {
      return entry.loadPromise ?? Promise.resolve()
    }
    entry.loadPromise = runQueued(entry, async () => {
      try {
        const result = await readSafe(entry.key)
        if (!result.ok) {
          // Retain pending changes without writing so a later recovery can reconcile onto real stored state.
          entry.retryReadAt = now() + CLOSED_BOT_GROUP_THREADS_RETRY_COOLDOWN_MS
          if (!entry.snapshot.loaded || !entry.snapshot.memoryOnly) {
            const record = applyPendingClosedThreadChanges({}, entry.pending)
            entry.snapshot = { loaded: true, memoryOnly: true, record }
            notify(entry)
          }
          return
        }
        entry.retryReadAt = 0
        entry.hasStoredRow = result.hasStoredRow === true || hasClosed(result.record)
        const pending = entry.pending
        entry.pending = []
        const merged = applyPendingClosedThreadChanges(result.record, pending)
        const needsWrite = merged !== result.record || result.refresh === true
        entry.snapshot = { loaded: true, memoryOnly: false, record: merged }
        entry.unpersisted = needsWrite
        notify(entry)
        if (needsWrite) {
          entry.pendingWriteScope =
            pending.length > 0
              ? pendingActiveScope(pending)
              : (Object.keys(merged)[0] ?? LOCAL_EXECUTION_HOST_ID)
          await persistSnapshot(entry, merged, entry.pendingWriteScope)
        }
      } finally {
        entry.loadPromise = null
      }
    })
    return entry.loadPromise
  }

  function getSnapshot(key: string): ClosedThreadsSnapshot {
    return entries.get(key)?.snapshot ?? INITIAL_SNAPSHOT
  }

  const canRetryWrite = (e: ClosedThreadsKeyEntry): boolean =>
    !e.loadPromise && e.snapshot.loaded && !e.snapshot.memoryOnly && e.unpersisted && !e.writeQueued

  function subscribe(key: string, listener: () => void): () => void {
    const entry = getOrCreateEntry(key)
    entry.listeners.add(listener)
    void ensureLoaded(entry)
    if (canRetryWrite(entry) && now() >= entry.retryWriteAt) {
      scheduleWrite(entry, entry.pendingWriteScope)
    }
    return () => {
      entry.listeners.delete(listener)
      maybeEvict(entry)
    }
  }

  function setClosed(key: string, scope: string, id: string, closed: boolean): void {
    const entry = getOrCreateEntry(key)
    const prev = entry.snapshot
    const nextRecord = applyClosedThreadChange(prev.record, scope, id, closed)
    if (!prev.loaded || prev.memoryOnly) {
      // Always queue even a no-op reopen before load completes so it still applies to stored closes once read.
      entry.pending = [
        ...entry.pending.filter((change) => change.scope !== scope || change.id !== id),
        { scope, id, closed }
      ]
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
    entry.unpersisted = true
    notify(entry)
    scheduleWrite(entry, scope)
  }

  function clearScope(key: string, scope: string): Promise<void> {
    const entry = getOrCreateEntry(key)
    return runQueued(entry, async () => {
      entry.pending = entry.pending.filter((change) => change.scope !== scope)
      const hadScope = scope in entry.snapshot.record
      if (hadScope) {
        entry.snapshot = {
          ...entry.snapshot,
          record: removeClosedThreadScope(entry.snapshot.record, scope)
        }
        notify(entry)
      }
      if (entry.snapshot.loaded && !entry.snapshot.memoryOnly) {
        const next = entry.snapshot.record
        const deletingGroup = !hasClosed(next)
        if (hadScope || entry.unpersisted || (entry.hasStoredRow && deletingGroup)) {
          await persistSnapshot(entry, next, scope, { deletingGroup })
        }
        return
      }
      const result = await readSafe(key)
      const emptyTombstone = result.ok && result.hasStoredRow === true && !hasClosed(result.record)
      if (!result.ok || (!(scope in result.record) && !emptyTombstone)) {
        return
      }
      const next = removeClosedThreadScope(result.record, scope)
      await persistSnapshot(entry, next, scope, { deletingGroup: !hasClosed(next) }, false)
    })
  }

  const flushUnpersisted = (): void => {
    entries.forEach((entry) => {
      if (canRetryWrite(entry)) {
        scheduleWrite(entry, entry.pendingWriteScope)
      } else if (entry.snapshot.memoryOnly && entry.pending.length > 0 && !entry.loadPromise) {
        void ensureLoaded(entry, true)
      }
    })
  }

  function whenIdle(key: string): Promise<void> {
    return entries.get(key)?.writeChain ?? Promise.resolve()
  }

  return { getSnapshot, subscribe, setClosed, clearScope, flushUnpersisted, whenIdle }
}

export const defaultClosedBotGroupThreadsStore = createClosedBotGroupThreadsStore(
  createDefaultClosedBotGroupThreadsBackend()
)

// Backgrounding may be the last chance before iOS/Android kills the WebView, so retry unpersisted writes then.
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      defaultClosedBotGroupThreadsStore.flushUnpersisted()
    }
  })
}

export async function clearClosedBotGroupThreads(
  hostId: string,
  groupId: string,
  executionHost?: ExecutionHostId
): Promise<void> {
  const key = closedBotGroupThreadsStorageKey(hostId, groupId)
  const scope = closedBotGroupThreadsScope(executionHost)
  await defaultClosedBotGroupThreadsStore.clearScope(key, scope)
}
