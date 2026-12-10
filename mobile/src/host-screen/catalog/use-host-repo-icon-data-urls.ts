import { useEffect, useRef, useState } from 'react'
import { subscribeSharedClientEvents } from '../../transport/connection/shared-client-events'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  readHostMethodReply,
  sidebarRepoIconsRead
} from '../sidebar-feed/host-sidebar-feed-operations'
import { RepoIconFetchQueue } from './repo-icon-fetch-queue'

const NO_DATA_URLS: ReadonlyMap<string, string | null> = new Map()

type IconFetchSession = {
  client: RpcClient
  queue: RepoIconFetchQueue
  disposed: boolean
}

type IconReadState = {
  client: RpcClient | null
  dataUrls: ReadonlyMap<string, string | null>
}

function pumpSession(
  session: IconFetchSession,
  idsRef: { readonly current: readonly string[] },
  setRead: (next: IconReadState) => void
): void {
  if (session.disposed || session.client.getState() !== 'connected') {
    return
  }
  const batch = session.queue.takeNextBatch()
  if (!batch) {
    return
  }
  void sidebarRepoIconsRead
    .request(session.client, { ids: batch.ids })
    .then((reply) => readHostMethodReply(reply, sidebarRepoIconsRead.interpret))
    .catch(() => ({ kind: 'failed' as const }))
    .then((reply) => {
      if (session.disposed) {
        return
      }
      const now = Date.now()
      const outcome =
        reply.kind === 'answered'
          ? { kind: 'answered' as const, icons: reply.value.icons }
          : reply.kind === 'unavailable'
            ? { kind: 'unavailable' as const }
            : { kind: 'failed' as const }
      const settled = session.queue.settleBatch(batch, outcome, now)
      if (settled.changed) {
        setRead({ client: session.client, dataUrls: session.queue.snapshotResolved() })
      }
      if (settled.needsRequeue.length > 0 && session.client.getState() === 'connected') {
        const activeIds = new Set(idsRef.current)
        const stillActive = settled.needsRequeue.filter((id) => activeIds.has(id))
        session.queue.enqueue(stillActive, now)
      }
      pumpSession(session, idsRef, setRead)
    })
}

// Read icons per content-hash id and client with serialized batches and bounded cooldown retries.
export function useHostRepoIconDataUrls(
  client: RpcClient | null,
  ids: readonly string[],
  refreshGeneration?: number
): ReadonlyMap<string, string | null> {
  // Keyed by client: another host's icons never show here.
  const [read, setRead] = useState<IconReadState>({ client, dataUrls: NO_DATA_URLS })
  const sessionRef = useRef<IconFetchSession | null>(null)
  const idsRef = useRef<readonly string[]>(ids)
  const refreshRef = useRef<{ client: RpcClient | null; generation: number | undefined }>({
    client,
    generation: refreshGeneration
  })

  useEffect(() => {
    if (!client) {
      sessionRef.current = null
      return
    }
    const session: IconFetchSession = {
      client,
      queue: new RepoIconFetchQueue(),
      disposed: false
    }
    sessionRef.current = session
    let wasConnected = client.getState() === 'connected'
    const unsubscribe = client.onStateChange((state) => {
      if (session.disposed) {
        return
      }
      if (state !== 'connected') {
        wasConnected = false
        session.queue.clearPendingQueue()
        return
      }
      if (!wasConnected) {
        wasConnected = true
        session.queue.resetRetries({ clearUnavailable: true })
        if (session.queue.sync(idsRef.current, Date.now())) {
          setRead({ client: session.client, dataUrls: session.queue.snapshotResolved() })
        }
        pumpSession(session, idsRef, setRead)
      }
    })
    const unsubscribeEvents = subscribeSharedClientEvents(client, (event) => {
      if (event.type === 'settingsChanged' && event.keys.includes('privacyModeEnabled')) {
        session.queue.resetRetries()
        session.queue.sync(idsRef.current, Date.now())
        pumpSession(session, idsRef, setRead)
      }
    })
    return () => {
      unsubscribe()
      unsubscribeEvents()
      session.disposed = true
      if (sessionRef.current === session) {
        sessionRef.current = null
      }
    }
  }, [client])

  useEffect(() => {
    idsRef.current = ids
    const session = sessionRef.current
    if (!client || !session || session.client !== client) {
      refreshRef.current = { client, generation: refreshGeneration }
      return
    }
    const manualRefresh =
      refreshGeneration !== undefined &&
      refreshRef.current.client === client &&
      refreshRef.current.generation !== refreshGeneration
    refreshRef.current = { client, generation: refreshGeneration }
    if (manualRefresh) {
      session.queue.resetRetries()
    }
    if (client.getState() === 'connected') {
      if (session.queue.sync(ids, Date.now())) {
        setRead({ client: session.client, dataUrls: session.queue.snapshotResolved() })
      }
      pumpSession(session, idsRef, setRead)
    }
  }, [client, ids, refreshGeneration])

  return read.client === client ? read.dataUrls : NO_DATA_URLS
}
