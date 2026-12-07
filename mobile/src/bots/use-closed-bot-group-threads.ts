import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { closedBotGroupThreadsStorageKey } from '../mobile-web-shell/page-storage/page-storage-keys'
import { closedBotGroupThreadsScope } from './closed-bot-group-threads-codec'
import { defaultClosedBotGroupThreadsStore } from './closed-bot-group-threads-store'
import { subscribeMirroredKey } from '../storage/mirrored-storage-keys'

export { clearClosedBotGroupThreads } from './closed-bot-group-threads-store'

export function useClosedBotGroupThreads(
  hostId: string | undefined,
  groupId: string | undefined,
  executionHost?: ExecutionHostId
) {
  const key = hostId && groupId ? closedBotGroupThreadsStorageKey(hostId, groupId) : null
  const scope = closedBotGroupThreadsScope(executionHost)
  const subscribeForKey = useCallback(
    (listener: () => void) => {
      if (!key) {
        return () => {}
      }
      const stop = defaultClosedBotGroupThreadsStore.subscribe(key, listener)
      // Native Home and the room web view share storage through the shell.
      const stopMirrored = subscribeMirroredKey(key, (value, source) => {
        if (source === 'page') {
          defaultClosedBotGroupThreadsStore.receiveStorage(key, value)
        }
      })
      return () => {
        stopMirrored()
        stop()
      }
    },
    [key]
  )
  const getSnapshotForKey = useCallback(
    () => (key ? defaultClosedBotGroupThreadsStore.getSnapshot(key) : null),
    [key]
  )
  const snapshot = useSyncExternalStore(subscribeForKey, getSnapshotForKey, getSnapshotForKey)
  const setClosed = useCallback(
    (id: string, closed: boolean) => {
      if (key) {
        defaultClosedBotGroupThreadsStore.setClosed(key, scope, id, closed)
      }
    },
    [key, scope]
  )
  const closedThreads = useMemo<ReadonlySet<string>>(
    () => new Set(snapshot?.record[scope] ?? []),
    [snapshot, scope]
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
