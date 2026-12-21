// Live-only observers for cross-host `@` mentions: zero subscriptions while closed, retained inputs across warm reopens.
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useQueries, useQueryClient } from '@tanstack/react-query'
import {
  getHostListLoadRevision,
  subscribeHostListLoadRevision
} from '../host-catalog/host-list-load-sharing'
import { hostObserverOptions, type HostQuery } from '../query/host-query'
import { hostQueryKey, type HostQueryParams } from '../query/host-query-key'
import { connectionHostStatus, hostConnectionEpoch } from '../query/host-status-query'
import {
  useOptionalRpcClientContext,
  type RpcClientContextValue
} from '../transport/connection/rpc-client-context-contract'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  getHostBotsVersion,
  readListedHostBotsForSource,
  subscribeHostBots
} from './host-bot-store'
import type { PhoneBot } from './host-bots-operations'
import { botClientId, botListSource } from './host-bots-read'
import {
  loadPublicHostCatalog,
  type HostTarget,
  type PublicHostCatalogEntry
} from './paired-server-host-query'

const EMPTY: readonly never[] = []
const EMPTY_CAT: ReadonlyMap<string, PublicHostCatalogEntry> = new Map()
const EMPTY_MAP: ReadonlyMap<string, never> = new Map<string, never>()
const NO_SUB = () => () => {}
const firstCat = (rs: readonly { data?: ReadonlyMap<string, PublicHostCatalogEntry> }[]) =>
  rs[0]?.data ?? EMPTY_CAT
const stampOf = (
  rs: readonly { dataUpdateCount?: number; dataUpdatedAt: number; isStale?: boolean }[]
) =>
  `${rs.length}:${rs.map((r) => `${r.dataUpdateCount ?? 0}@${r.dataUpdatedAt}:${r.isStale ? 1 : 0}`).join(',')}`

function readClients(
  rpc: RpcClientContextValue | null,
  pid: string | null,
  envId: string | null,
  client: RpcClient | null
) {
  const entries = (rpc?.getAllClients() ?? EMPTY).map((e) => ({
    hostId: e.hostId,
    client: e.client,
    connected: e.client.getState() === 'connected',
    epoch: hostConnectionEpoch(e.client)
  }))
  const paired = !pid
    ? null
    : !envId
      ? client
      : (entries.find((e) => e.hostId === pid)?.client ??
        client?.requestRoute?.(undefined)?.intermediary ??
        null)
  const known = paired ? entries.find((e) => e.client === paired) : undefined
  const conn = known ? known.connected : paired?.getState() === 'connected'
  const epoch = known ? known.epoch : paired ? hostConnectionEpoch(paired) : ''
  const caps = paired ? connectionHostStatus(paired)?.status.capabilities : undefined
  const inst = client
    ? (connectionHostStatus(client)?.status.hostDescriptor?.installationId ?? null)
    : null
  const parts = entries
    .map((e) => `${e.hostId}:${botClientId(e.client)}:${+e.connected}:${e.epoch}`)
    .join('|')
  const pKey = paired ? `${botClientId(paired)}:${+conn}:${epoch}:${caps?.length ?? 0}` : ''
  return {
    entries,
    paired,
    conn,
    epoch,
    caps,
    inst,
    key: `${pid ?? ''}\0${envId ?? ''}\0${inst ?? ''}\0${pKey}#${parts}`
  }
}
const EMPTY_CLIENTS = readClients(null, null, null, null)

export function useLiveMentionClients(
  live: boolean,
  pid: string | null,
  envId: string | null,
  client: RpcClient | null
) {
  const rpc = useOptionalRpcClientContext()
  const [rev, setRev] = useState(0)
  const [kept, setKept] = useState(EMPTY_CLIENTS)
  const raw = useMemo(
    () => (live && rev >= 0 ? readClients(rpc, pid, envId, client) : null),
    [live, rpc, pid, envId, client, rev]
  )
  const cur = raw && raw.key !== kept.key ? raw : kept
  if (raw && raw.key !== kept.key) {
    setKept(raw)
  }
  useEffect(() => {
    if (!live) {
      return
    }
    const bump = () => setRev((n) => n + 1)
    const unique = new Set<RpcClient>([
      ...cur.entries.map((e) => e.client),
      ...(cur.paired ? [cur.paired] : [])
    ])
    const stops = [...unique].map((c) => c.onStateChange(bump))
    const unsub = rpc?.subscribeAllHosts?.(bump)
    return () => {
      stops.forEach((s) => s())
      unsub?.()
    }
  }, [live, rpc, cur])
  return cur
}

export function usePublicMentionCatalog(enabled: boolean) {
  const [kept, setKept] = useState({ rev: -1, cat: EMPTY_CAT })
  const liveRev = useSyncExternalStore(
    enabled ? subscribeHostListLoadRevision : NO_SUB,
    enabled ? getHostListLoadRevision : () => kept.rev,
    () => 0
  )
  const rev = enabled ? liveRev : kept.rev
  const q = useMemo(
    () =>
      rev < 0
        ? EMPTY
        : [
            {
              queryKey: ['orca', 'hostCatalog', 'mentions', rev] as const,
              queryFn: loadPublicHostCatalog,
              staleTime: 60_000,
              gcTime: 300_000,
              refetchOnWindowFocus: false
            }
          ],
    [rev]
  )
  const loaded = useQueries({ queries: enabled ? q : EMPTY, combine: firstCat })
  if (enabled && (kept.rev !== liveRev || kept.cat !== loaded)) {
    setKept({ rev: liveRev, cat: loaded })
  }
  return enabled ? loaded : kept.cat
}

export function useCrossHostQueryMap<TIn extends HostQueryParams, T>(
  live: boolean,
  targets: readonly HostTarget[],
  query: HostQuery<TIn, T>,
  inpOf: (t: HostTarget) => TIn,
  ok?: (d: T, t: HostTarget) => boolean
): ReadonlyMap<string, T> {
  const qc = useQueryClient()
  const opts = useMemo(
    () =>
      targets.map((t) => ({
        ...hostObserverOptions(
          query,
          t.offline ? null : t.rpcClient,
          t.pairedHostId,
          { exec: t.exec },
          inpOf(t)
        ),
        enabled: false
      })),
    [targets, query, inpOf]
  )
  const stamp = useQueries({ queries: live ? opts : EMPTY, combine: stampOf })
  const [kept, setKept] = useState<{
    targets: readonly HostTarget[]
    stamp: string
    map: ReadonlyMap<string, T>
  }>({ targets: EMPTY, stamp: '', map: EMPTY_MAP })
  if (!live || (kept.targets === targets && kept.stamp === stamp)) {
    return kept.map
  }
  let out: Map<string, T> | null = null
  for (const t of stamp ? targets : EMPTY) {
    const d = qc.getQueryData<T>(
      hostQueryKey(t.pairedHostId, query.family, { exec: t.exec }, inpOf(t))
    )
    if (d !== undefined && (!ok || ok(d, t))) {
      ;(out ??= new Map()).set(t.hostKey, d)
    }
  }
  const map: ReadonlyMap<string, T> = out ?? EMPTY_MAP
  setKept({ targets, stamp, map })
  return map
}

type Lists = readonly (readonly PhoneBot[] | undefined)[]
const EMPTY_LISTS: Lists = EMPTY
const EMPTY_READER = { sub: NO_SUB, get: () => EMPTY_LISTS, kept: () => EMPTY_LISTS }

export function useCrossHostBotLists(live: boolean, sources: readonly HostTarget[]): Lists {
  const r = useMemo(() => {
    if (!sources.length) {
      return EMPTY_READER
    }
    const idx = new Map(sources.map((s, i) => [s.hostKey, i]))
    const srcs = sources.map((s) => botListSource(s.rpcClient))
    let ver = -1
    let active = false
    let dirty: Set<number> | null = null
    let snap: Lists = EMPTY_LISTS
    const get = () => {
      const v = getHostBotsVersion()
      if (ver === v) {
        return snap
      }
      const next: (readonly PhoneBot[] | undefined)[] = dirty
        ? snap.slice()
        : sources.map(() => undefined)
      let changed = !dirty && snap.length !== sources.length
      for (const i of dirty ?? sources.keys()) {
        const s = sources[i]!
        const val = readListedHostBotsForSource(s.hostKey, srcs[i], s.installationId)
        changed ||= val !== snap[i]
        next[i] = val
      }
      ver = v
      if (dirty) {
        dirty.clear()
      } else if (active) {
        dirty = new Set()
      }
      return changed ? (snap = next) : snap
    }
    const sub = (cb: () => void) => {
      active = true
      dirty = ver === getHostBotsVersion() ? new Set() : null
      const off = subscribeHostBots((key) => {
        const i = idx.get(key)
        if (i !== undefined) {
          dirty?.add(i)
          cb()
        } else if (dirty && !dirty.size) {
          ver = getHostBotsVersion()
        }
      })
      return () => {
        active = false
        dirty = null
        off()
      }
    }
    return { sub, get, kept: () => snap }
  }, [sources])
  return useSyncExternalStore(live ? r.sub : NO_SUB, live ? r.get : r.kept, () => EMPTY)
}
