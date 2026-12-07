import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { closedBotGroupThreadsStorageKey } from '../mobile-web-shell/page-storage/page-storage-keys'
import { closedBotGroupThreadsScope } from './closed-bot-group-threads-codec'
import { defaultClosedBotGroupThreadsStore } from './closed-bot-group-threads-store'

export { clearClosedBotGroupThreads } from './closed-bot-group-threads-store'

export function useClosedBotGroupThreads(
  hostId: string,
  groupId: string,
  executionHost?: ExecutionHostId
) {
  const key = closedBotGroupThreadsStorageKey(hostId, groupId)
  const scope = closedBotGroupThreadsScope(executionHost)
  const subscribeForKey = useCallback(
    (listener: () => void) => defaultClosedBotGroupThreadsStore.subscribe(key, listener),
    [key]
  )
  const getSnapshotForKey = useCallback(
    () => defaultClosedBotGroupThreadsStore.getSnapshot(key),
    [key]
  )
  const snapshot = useSyncExternalStore(subscribeForKey, getSnapshotForKey, getSnapshotForKey)
  const setClosed = useCallback(
    (id: string, closed: boolean) => {
      defaultClosedBotGroupThreadsStore.setClosed(key, scope, id, closed)
    },
    [key, scope]
  )
  const closedThreads = useMemo<ReadonlySet<string>>(
    () => new Set(snapshot.record[scope] ?? []),
    [snapshot.record, scope]
  )
  return {
    closedThreads,
    ready: snapshot.loaded,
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
  const reopenKey = `${closedBotGroupThreadsStorageKey(hostId, groupId)}\0${closedBotGroupThreadsScope(executionHost)}`
  const reopenedScopeRef = useRef<string | null>(null)
  useEffect(() => {
    if (!ready || reopenedScopeRef.current === reopenKey) {
      return
    }
    reopenedScopeRef.current = reopenKey
    if (initialThreadId && threadId === initialThreadId && closedThreads.has(initialThreadId)) {
      setClosed(initialThreadId, false)
    }
  }, [closedThreads, initialThreadId, ready, reopenKey, setClosed, threadId])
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
