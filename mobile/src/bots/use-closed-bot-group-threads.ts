import AsyncStorage from '@react-native-async-storage/async-storage'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import {
  closedBotGroupThreadsStorageKey,
  PAGE_STORAGE_MAX_VALUE_CHARS
} from '../mobile-web-shell/page-storage/page-storage-keys'

export type ClosedBotGroupThreadsRecord = Record<string, string[]>

export type PendingClosedThreadChange = {
  scope: string
  id: string
  closed: boolean
}

export function closedBotGroupThreadsScope(executionHost?: ExecutionHostId): string {
  return executionHost && executionHost !== LOCAL_EXECUTION_HOST_ID
    ? executionHost
    : LOCAL_EXECUTION_HOST_ID
}

function uniqueThreadIds(value: readonly unknown[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of value) {
    if (typeof item === 'string' && item.length > 0 && !seen.has(item)) {
      seen.add(item)
      result.push(item)
    }
  }
  return result
}

export function parseClosedBotGroupThreads(raw: string | null): ClosedBotGroupThreadsRecord {
  if (raw === null) {
    return {}
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {}
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {}
  }
  const record: ClosedBotGroupThreadsRecord = {}
  for (const [scope, ids] of Object.entries(parsed)) {
    if (scope.length > 0 && Array.isArray(ids)) {
      const cleaned = uniqueThreadIds(ids)
      if (cleaned.length > 0) {
        record[scope] = cleaned
      }
    }
  }
  return record
}

export function serializeClosedBotGroupThreads(
  record: Readonly<Record<string, readonly string[]>>,
  activeScope: string,
  maxChars = PAGE_STORAGE_MAX_VALUE_CHARS
): string | null {
  const next: ClosedBotGroupThreadsRecord = {}
  for (const [scope, ids] of Object.entries(record)) {
    const cleaned = uniqueThreadIds(ids)
    if (cleaned.length > 0) {
      next[scope] = cleaned
    }
  }
  if (Object.keys(next).length === 0) {
    return null
  }
  let serialized = JSON.stringify(next)
  if (serialized.length <= maxChars) {
    return serialized
  }
  // Drop oldest closed thread IDs first so a long-lived group never hits the bridge value cap.
  const scopes = [activeScope, ...Object.keys(next).filter((scope) => scope !== activeScope)]
  for (const scope of scopes) {
    const ids = next[scope]
    while (ids && ids.length > 0 && serialized.length > maxChars) {
      ids.shift()
      if (ids.length === 0) {
        delete next[scope]
      }
      serialized = Object.keys(next).length === 0 ? '' : JSON.stringify(next)
    }
  }
  return serialized.length > 0 && serialized.length <= maxChars ? serialized : null
}

export function applyClosedThreadChange(
  record: ClosedBotGroupThreadsRecord,
  scope: string,
  id: string,
  closed: boolean
): ClosedBotGroupThreadsRecord {
  const current = record[scope] ?? []
  const alreadyClosed = current.includes(id)
  if (closed === alreadyClosed) {
    return record
  }
  const nextIds = closed ? [...current, id] : current.filter((item) => item !== id)
  const next: ClosedBotGroupThreadsRecord = { ...record }
  if (nextIds.length === 0) {
    delete next[scope]
  } else {
    next[scope] = nextIds
  }
  return next
}

export function applyPendingClosedThreadChanges(
  loaded: ClosedBotGroupThreadsRecord,
  pending: readonly PendingClosedThreadChange[]
): ClosedBotGroupThreadsRecord {
  let next = loaded
  for (const change of pending) {
    next = applyClosedThreadChange(next, change.scope, change.id, change.closed)
  }
  return next
}

function writeClosedBotGroupThreads(
  key: string,
  record: ClosedBotGroupThreadsRecord,
  scope: string
): Promise<void> {
  const serialized = serializeClosedBotGroupThreads(record, scope)
  return serialized === null ? AsyncStorage.removeItem(key) : AsyncStorage.setItem(key, serialized)
}

export async function clearClosedBotGroupThreads(
  hostId: string,
  groupId: string,
  executionHost?: ExecutionHostId
): Promise<void> {
  const key = closedBotGroupThreadsStorageKey(hostId, groupId)
  const scope = closedBotGroupThreadsScope(executionHost)
  try {
    const record = parseClosedBotGroupThreads(await AsyncStorage.getItem(key))
    if (!(scope in record)) {
      return
    }
    delete record[scope]
    await writeClosedBotGroupThreads(key, record, scope)
  } catch {
    // Best-effort cleanup after deleting a group.
  }
}

type ClosedThreadsStoreState = {
  key: string
  loaded: boolean
  memoryOnly: boolean
  record: ClosedBotGroupThreadsRecord
  pending: PendingClosedThreadChange[]
}

function emptyStoreState(key: string): ClosedThreadsStoreState {
  return { key, loaded: false, memoryOnly: false, record: {}, pending: [] }
}

export function useClosedBotGroupThreads(
  hostId: string,
  groupId: string,
  executionHost?: ExecutionHostId
) {
  const key = closedBotGroupThreadsStorageKey(hostId, groupId)
  const scope = closedBotGroupThreadsScope(executionHost)
  const [store, setStore] = useState<ClosedThreadsStoreState>(() => emptyStoreState(key))
  const storeRef = useRef(store)
  const scopeRef = useRef(scope)
  scopeRef.current = scope
  const writeChainRef = useRef<Promise<void>>(Promise.resolve())

  const commitStore = useCallback((next: ClosedThreadsStoreState) => {
    storeRef.current = next
    setStore(next)
  }, [])

  const enqueueWrite = useCallback(
    (writeKey: string, writeScope: string, nextRecord: ClosedBotGroupThreadsRecord) => {
      writeChainRef.current = writeChainRef.current
        .then(() => writeClosedBotGroupThreads(writeKey, nextRecord, writeScope))
        .catch(() => {
          // Keep the in-memory state if persistence is unavailable on this shell.
        })
    },
    []
  )

  useEffect(() => {
    let cancelled = false
    if (storeRef.current.key !== key) {
      commitStore(emptyStoreState(key))
    }
    const finishLoad = (loadedRecord: ClosedBotGroupThreadsRecord, memoryOnly: boolean) => {
      if (cancelled) {
        return
      }
      const pending = storeRef.current.key === key ? storeRef.current.pending : []
      const merged = applyPendingClosedThreadChanges(loadedRecord, pending)
      commitStore({ key, loaded: true, memoryOnly, record: merged, pending: [] })
      if (!memoryOnly && merged !== loadedRecord) {
        enqueueWrite(key, scopeRef.current, merged)
      }
    }
    void writeChainRef.current
      .then(() => AsyncStorage.getItem(key))
      .then(
        (raw) => finishLoad(parseClosedBotGroupThreads(raw), false),
        // Any rejected read falls back to an empty memory-only set so saves never overwrite storage.
        () => finishLoad({}, true)
      )
    return () => {
      cancelled = true
    }
  }, [commitStore, enqueueWrite, key])

  const setClosed = useCallback(
    (id: string, closed: boolean) => {
      const prev = storeRef.current.key === key ? storeRef.current : emptyStoreState(key)
      const nextRecord = applyClosedThreadChange(prev.record, scope, id, closed)
      if (!prev.loaded) {
        commitStore({
          ...prev,
          record: nextRecord,
          pending: [...prev.pending, { scope, id, closed }]
        })
        return
      }
      if (nextRecord === prev.record) {
        return
      }
      commitStore({ ...prev, record: nextRecord })
      if (!prev.memoryOnly) {
        enqueueWrite(key, scope, nextRecord)
      }
    },
    [commitStore, enqueueWrite, key, scope]
  )

  const activeStore = store.key === key ? store : emptyStoreState(key)
  const closedThreads = useMemo<ReadonlySet<string>>(
    () => new Set(activeStore.record[scope] ?? []),
    [activeStore.record, scope]
  )
  return {
    closedThreads,
    ready: activeStore.loaded,
    setClosed
  }
}

export type MobileBotGroupThreadsState = {
  threadId: string | undefined
  closedThreads: ReadonlySet<string>
  openRoom: (nextThreadId: string | undefined) => void
  closeThread: (id: string) => void
}

/** Active room plus persisted closed-thread state for one group room. */
export function useMobileBotGroupThreads(
  hostId: string,
  groupId: string,
  executionHost: ExecutionHostId | undefined,
  initialThreadId: string | undefined
): MobileBotGroupThreadsState {
  const [threadId, setThreadId] = useState<string | undefined>(initialThreadId)
  const { closedThreads, ready, setClosed } = useClosedBotGroupThreads(
    hostId,
    groupId,
    executionHost
  )
  useEffect(() => {
    if (ready && threadId && closedThreads.has(threadId)) {
      setClosed(threadId, false)
    }
  }, [closedThreads, ready, setClosed, threadId])
  const openRoom = useCallback(
    (nextThreadId: string | undefined) => {
      if (nextThreadId) {
        setClosed(nextThreadId, false)
      }
      setThreadId(nextThreadId)
    },
    [setClosed]
  )
  const closeThread = useCallback(
    (id: string) => {
      setThreadId((current) => (current === id ? undefined : current))
      setClosed(id, true)
    },
    [setClosed]
  )
  return { threadId, closedThreads, openRoom, closeThread }
}
