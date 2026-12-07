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
import { useSerializedStoredState } from '../storage/use-serialized-stored-state'

export type ClosedBotGroupThreadsRecord = Record<string, string[]>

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
  if (Array.isArray(parsed)) {
    const ids = uniqueThreadIds(parsed)
    return ids.length > 0 ? { [LOCAL_EXECUTION_HOST_ID]: ids } : {}
  }
  if (!parsed || typeof parsed !== 'object') {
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

function isUnsupportedHostAreaRead(error: unknown): boolean {
  return error instanceof Error && error.message.includes('this page may not read that key')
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
    const serialized = serializeClosedBotGroupThreads(record, scope)
    if (serialized === null) {
      await AsyncStorage.removeItem(key)
    } else {
      await AsyncStorage.setItem(key, serialized)
    }
  } catch {
    // Best-effort cleanup after deleting a group.
  }
}

export function useClosedBotGroupThreads(
  hostId: string,
  groupId: string,
  executionHost?: ExecutionHostId
) {
  const key = closedBotGroupThreadsStorageKey(hostId, groupId)
  const scope = closedBotGroupThreadsScope(executionHost)
  const load = useCallback(async (): Promise<ClosedBotGroupThreadsRecord | null> => {
    try {
      const raw = await AsyncStorage.getItem(key)
      return parseClosedBotGroupThreads(raw)
    } catch (error) {
      // Older native shells refuse unknown host-area keys; keep closing working in memory.
      if (isUnsupportedHostAreaRead(error)) {
        return {}
      }
      return null
    }
  }, [key])
  const save = useCallback(
    (value: ClosedBotGroupThreadsRecord | null | undefined) => {
      const serialized = value ? serializeClosedBotGroupThreads(value, scope) : null
      return serialized === null
        ? AsyncStorage.removeItem(key)
        : AsyncStorage.setItem(key, serialized)
    },
    [key, scope]
  )
  const { value, setValue, persist, refresh } = useSerializedStoredState<
    ClosedBotGroupThreadsRecord | null | undefined
  >(undefined, load, save)
  useEffect(() => {
    setValue(undefined)
    refresh()
  }, [refresh, setValue])
  const setClosed = useCallback(
    (id: string, closed: boolean) => {
      if (!value) {
        return
      }
      const current = value[scope] ?? []
      const alreadyClosed = current.includes(id)
      if (closed === alreadyClosed) {
        return
      }
      const nextIds = closed ? [...current, id] : current.filter((item) => item !== id)
      const next: ClosedBotGroupThreadsRecord = { ...value }
      if (nextIds.length === 0) {
        delete next[scope]
      } else {
        next[scope] = nextIds
      }
      setValue(next)
      persist(next)
    },
    [persist, scope, setValue, value]
  )
  const retry = useCallback(() => {
    setValue(undefined)
    refresh()
  }, [refresh, setValue])
  const closedThreads = useMemo<ReadonlySet<string>>(
    () => new Set(value?.[scope] ?? []),
    [scope, value]
  )
  return {
    closedThreads,
    ready: value !== null && value !== undefined,
    loadFailed: value === null,
    retry,
    setClosed
  }
}

export type MobileBotGroupThreadsState = {
  threadId: string | undefined
  closedThreads: ReadonlySet<string>
  ready: boolean
  loadFailed: boolean
  retry: () => void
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
  const { closedThreads, ready, loadFailed, retry, setClosed } = useClosedBotGroupThreads(
    hostId,
    groupId,
    executionHost
  )
  const reopenedInitialRef = useRef(false)
  useEffect(() => {
    if (reopenedInitialRef.current || !ready) {
      return
    }
    reopenedInitialRef.current = true
    if (initialThreadId && threadId === initialThreadId && closedThreads.has(initialThreadId)) {
      setClosed(initialThreadId, false)
    }
  }, [closedThreads, initialThreadId, ready, setClosed, threadId])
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
      setClosed(id, true)
      setThreadId((current) => (current === id ? undefined : current))
    },
    [setClosed]
  )
  return { threadId, closedThreads, ready, loadFailed, retry, openRoom, closeThread }
}
