import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { closedBotGroupThreadsStorageKey } from '../mobile-web-shell/page-storage/page-storage-keys'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { closedBotGroupThreadsScope } from './closed-bot-group-threads-codec'
import { defaultClosedBotGroupThreadsStore } from './closed-bot-group-threads-store'
import { botErrorText } from './core/bot-failure-message'
import { groupNewThread } from './bot-group-operations'

export { clearClosedBotGroupThreads } from './closed-bot-group-threads-store'

function useClosedBotGroupThreads(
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
  const { closedThreads, setClosed } = useClosedBotGroupThreads(hostId, groupId, executionHost)
  const reopenKey = `${closedBotGroupThreadsStorageKey(hostId, groupId)}\0${closedBotGroupThreadsScope(executionHost)}`
  const reopenedScopeRef = useRef<string | null>(null)
  useEffect(() => {
    if (reopenedScopeRef.current === reopenKey) {
      return
    }
    reopenedScopeRef.current = reopenKey
    if (initialThreadId && threadId === initialThreadId) {
      setClosed(initialThreadId, false)
    }
  }, [initialThreadId, reopenKey, setClosed, threadId])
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

// Keeping try/finally outside the room lets React Compiler reuse the posts while typing.
export function useStartBotGroupThread(
  client: RpcClient,
  groupId: string,
  openRoom: (threadId: string) => void,
  setError: (error: string) => void
) {
  const [startingThread, setStartingThread] = useState(false)
  const startThread = useCallback(async () => {
    if (startingThread) {
      return
    }
    setStartingThread(true)
    try {
      const result = groupNewThread.interpret(
        await groupNewThread.request(client, { groupId }, { failWhenDisconnected: true })
      )
      openRoom(result.threadId)
    } catch (error) {
      setError(botErrorText(error))
    } finally {
      setStartingThread(false)
    }
  }, [client, groupId, openRoom, setError, startingThread])
  return { startThread, startingThread }
}
