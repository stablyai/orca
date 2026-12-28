import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { useShallow } from '@/store/shallow'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { HostListedChat, SavedThread } from './thread-record'

function chatHosts(rows: Iterable<SavedThread | null>): Set<ExecutionHostId> {
  const hosts = new Set<ExecutionHostId>()
  for (const row of rows) {
    if (row?.chat) {
      hosts.add(row.host)
    }
  }
  return hosts
}

const stableHosts = (hosts: Set<ExecutionHostId>) => hosts

/** Looks a row's chat up in its host's list. The function changes only when one of the lists does. */
export function useHostListedChats(
  active: readonly { row: SavedThread | null }[],
  saved: ReadonlyMap<string, SavedThread>
): (row: SavedThread) => HostListedChat {
  const savedHosts = useMemo(() => chatHosts(saved.values()), [saved])
  const allHosts = useMemo(
    () => new Set([...savedHosts, ...chatHosts(active.map(({ row }) => row))]),
    [savedHosts, active]
  )
  const hosts = useShallow(stableHosts)(allHosts)
  const feeds = useMemo(
    () =>
      [...hosts].flatMap((host) => {
        const target = structuredAgentSessionTargetForHost(host)
        return target ? [{ host, feed: getStructuredAgentSessionStatusFeed(target) }] : []
      }),
    [hosts]
  )
  const subscribe = useCallback(
    (listener: () => void) => {
      const stops = feeds.map(({ feed }) => feed.subscribeListedChats(listener))
      return () => stops.forEach((stop) => stop())
    },
    [feeds]
  )
  const read = useShallow(
    useCallback(
      () => new Map(feeds.map(({ host, feed }) => [host, feed.getListedChats()])),
      [feeds]
    )
  )
  const lists = useSyncExternalStore(
    subscribe,
    useCallback(() => read(undefined), [read])
  )
  return useCallback(
    (row) => {
      const list = row.chat ? lists.get(row.host) : null
      return list && row.chat ? (list.get(row.chat) ?? null) : undefined
    },
    [lists]
  )
}
