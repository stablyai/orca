// Live-only observers for cross-host `@` mentions: zero subscriptions or client enumeration while closed.
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useQueries, useQueryClient } from '@tanstack/react-query'
import {
  getHostListLoadRevision,
  subscribeHostListLoadRevision
} from '../host-catalog/host-list-load-sharing'
import { useKeptByKey } from '../hooks/use-kept-by-key'
import { hostObserverOptions, type HostQuery } from '../query/host-query'
import { hostQueryKey, type HostQueryParams } from '../query/host-query-key'
import { hostConnectionEpoch } from '../query/host-status-query'
import {
  useOptionalRpcClientContext,
  type RpcClientContextValue
} from '../transport/connection/rpc-client-context-contract'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { botClientId } from './host-bots-read'
import {
  loadPublicHostCatalog,
  type HostTarget,
  type PublicHostCatalogEntry
} from './paired-server-host-query'

const EMPTY_LIST: readonly never[] = []
const EMPTY_CATALOG: ReadonlyMap<string, PublicHostCatalogEntry> = new Map()
const EMPTY_QUERY_MAP: ReadonlyMap<string, never> = new Map<string, never>()
const NO_SUB = () => () => {}
const firstCatalog = (rs: readonly { data?: ReadonlyMap<string, PublicHostCatalogEntry> }[]) =>
  rs[0]?.data ?? EMPTY_CATALOG
const combineStamp = (
  rs: readonly { dataUpdateCount?: number; dataUpdatedAt: number; isStale?: boolean }[]
) =>
  `${rs.length}:${rs.map((r) => `${r.dataUpdateCount ?? 0}@${r.dataUpdatedAt}:${r.isStale ? 1 : 0}`).join(',')}`

type ClientEntry = { hostId: string; client: RpcClient; connected: boolean; epoch: string }
type ClientsSnapshot = {
  entries: readonly ClientEntry[]
  pairedClient: RpcClient | null
  pairedConnected: boolean
  pairedEpoch: string
  key: string
}
const EMPTY_CLIENTS: ClientsSnapshot = {
  entries: EMPTY_LIST,
  pairedClient: null,
  pairedConnected: false,
  pairedEpoch: '',
  key: ''
}

function readClientsSnapshot(
  rpcCtx: RpcClientContextValue | null,
  pairedHostId: string | null,
  activeEnvId: string | null,
  client: RpcClient | null
): ClientsSnapshot {
  const entries: ClientEntry[] = []
  const parts: string[] = []
  let pairedFromList: ClientEntry | undefined
  for (const e of rpcCtx ? rpcCtx.getAllClients() : EMPTY_LIST) {
    const entry: ClientEntry = {
      hostId: e.hostId,
      client: e.client,
      connected: e.client.getState() === 'connected',
      epoch: hostConnectionEpoch(e.client)
    }
    entries.push(entry)
    if (pairedHostId && e.hostId === pairedHostId && !pairedFromList) {
      pairedFromList = entry
    }
    parts.push(`${e.hostId}:${botClientId(e.client)}:${entry.connected ? 1 : 0}:${entry.epoch}`)
  }
  const pairedClient = !pairedHostId
    ? null
    : !activeEnvId
      ? client
      : (pairedFromList?.client ?? client?.requestRoute?.(undefined)?.intermediary ?? null)
  const known =
    pairedClient && pairedFromList?.client === pairedClient
      ? pairedFromList
      : pairedClient
        ? entries.find((e) => e.client === pairedClient)
        : undefined
  const pairedConnected = known ? known.connected : pairedClient?.getState() === 'connected'
  const pairedEpoch = known ? known.epoch : pairedClient ? hostConnectionEpoch(pairedClient) : ''
  const pKey = pairedClient
    ? `${botClientId(pairedClient)}:${pairedConnected ? 1 : 0}:${pairedEpoch}`
    : ''
  return { entries, pairedClient, pairedConnected, pairedEpoch, key: `${pKey}#${parts.join('|')}` }
}

export function useLiveMentionClients(
  live: boolean,
  pairedHostId: string | null,
  activeEnvId: string | null,
  client: RpcClient | null
): ClientsSnapshot {
  const rpcCtx = useOptionalRpcClientContext()
  const [rev, setRev] = useState(0)
  const raw = useMemo(
    () =>
      live && rev >= 0
        ? readClientsSnapshot(rpcCtx, pairedHostId, activeEnvId, client)
        : EMPTY_CLIENTS,
    [live, rpcCtx, pairedHostId, activeEnvId, client, rev]
  )
  const clients = useKeptByKey(raw.key, raw)
  useEffect(() => {
    if (!live) {
      return
    }
    const bump = () => setRev((n) => n + 1)
    const stops: (() => void)[] = []
    const seen = new Set<RpcClient>()
    const watch = (c: RpcClient | null) => {
      if (c && !seen.has(c)) {
        seen.add(c)
        stops.push(c.onStateChange(bump))
      }
    }
    const unsubAll = rpcCtx?.subscribeAllHosts?.(bump)
    if (unsubAll) {
      stops.push(unsubAll)
    }
    clients.entries.forEach((e) => watch(e.client))
    watch(clients.pairedClient)
    return () => stops.forEach((s) => s())
  }, [live, rpcCtx, clients])
  return clients
}

export function usePublicMentionCatalog(
  enabled: boolean
): ReadonlyMap<string, PublicHostCatalogEntry> {
  const rev = useSyncExternalStore(
    enabled ? subscribeHostListLoadRevision : NO_SUB,
    enabled ? getHostListLoadRevision : () => 0,
    () => 0
  )
  const queries = useMemo(
    () =>
      enabled
        ? [
            {
              queryKey: ['orca', 'hostCatalog', 'mentions', rev] as const,
              queryFn: loadPublicHostCatalog,
              staleTime: 60_000,
              gcTime: 5 * 60_000,
              refetchOnWindowFocus: false
            }
          ]
        : EMPTY_LIST,
    [enabled, rev]
  )
  return useQueries({ queries, combine: firstCatalog })
}

export function useCrossHostQueryMap<TInput extends HostQueryParams, TData>(
  live: boolean,
  targets: readonly HostTarget[],
  query: HostQuery<TInput, TData>,
  inputOf: (t: HostTarget) => TInput
): ReadonlyMap<string, TData> {
  const qc = useQueryClient()
  const queries = useMemo(
    () =>
      live && targets.length
        ? targets.map((t) => ({
            ...hostObserverOptions(
              query,
              t.offline ? null : t.rpcClient,
              t.pairedHostId,
              { exec: t.exec },
              inputOf(t)
            ),
            enabled: false
          }))
        : EMPTY_LIST,
    [live, targets, query, inputOf]
  )
  const stamp = useQueries({ queries, combine: combineStamp })
  return useMemo(() => {
    if (!live || !targets.length || !stamp) {
      return EMPTY_QUERY_MAP
    }
    const out = new Map<string, TData>()
    for (const t of targets) {
      const d = qc.getQueryData<TData>(
        hostQueryKey(t.pairedHostId, query.family, { exec: t.exec }, inputOf(t))
      )
      if (d !== undefined) {
        out.set(t.hostKey, d)
      }
    }
    return out.size ? out : EMPTY_QUERY_MAP
  }, [live, targets, stamp, qc, query.family, inputOf])
}
