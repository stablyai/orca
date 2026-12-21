// Event-driven cross-host `@` bot discovery on mobile: zero RPCs / zero map clones / zero target rebuilds
// on warm `@` opens, cold-cache-only coalesced list reads, and zero `bots.roster` calls on empty hosts.
import { useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { botTemplateText } from '../../../src/shared/bots/bot-template-text'
import { botMentionServer } from '../../../src/shared/bots/bot-mention-targets'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { useOptionalHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'
import type { HostCatalogEntry } from '../host-catalog/host-profile'
import { useKeptByKey } from '../hooks/use-kept-by-key'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { hostObserverOptions, type HostQuery } from '../query/host-query'
import { hostQueryKey, type HostQueryParams } from '../query/host-query-key'
import { connectionHostStatus } from '../query/host-status-query'
import { useOptionalRpcClientContext } from '../transport/connection/rpc-client-context-contract'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { relaysToServers } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { relayHostsFeed } from '../worktree/execution-hosts/relay-hosts-feed'
import { WorkspaceServerContext } from '../worktree/execution-hosts/workspace-server-context'
import { mobileBotAvatarSource } from './host-bot-row-facts'
import { useAllListedHostBots } from './host-bot-store'
import { botClientId, botRelayFeeds, readHostBots } from './host-bots-read'
import {
  buildPairingTargets,
  buildRelayedServerTargets,
  pairedServerHostQuery,
  resolveMobileCrossHostSources,
  type HostTarget
} from './paired-server-host-query'
import { botPurposesQuery } from './use-bot-purposes'
import type { MentionBot } from '../session/native-chat/composer/menus/use-mobile-native-chat-mention-bots'

const EMPTY_LIST: readonly never[] = []
const EMPTY_MAP: ReadonlyMap<string, HostCatalogEntry> = new Map()
const NO_UNSUB = () => {}
const EMPTY_INPUT: Record<string, never> = {}
const CATALOG_KEY = ['orca', 'hostCatalog', 'mentions'] as const
const combineStamp = (rs: readonly { dataUpdateCount?: number; dataUpdatedAt: number }[]) =>
  `${rs.length}:${rs.map((r) => `${r.dataUpdateCount ?? 0}@${r.dataUpdatedAt}`).join(',')}`
const pairingInputOf = () => EMPTY_INPUT
const purposeInputOf = (t: HostTarget) => ({ clientId: botClientId(t.rpcClient) })
const loadCatalogLazy = async () => (await import('../host-catalog/host-store')).loadHostCatalog()
const toCatalogMap = (list: HostCatalogEntry[]): ReadonlyMap<string, HostCatalogEntry> =>
  new Map(list.map((e) => [e.id, e]))

function useCrossHostQueryMap<TInput extends HostQueryParams, TData>(
  targets: readonly HostTarget[],
  query: HostQuery<TInput, TData>,
  open: boolean,
  inputOf: (t: HostTarget) => TInput
): ReadonlyMap<string, TData> {
  const qc = useQueryClient()
  const queries = useMemo(
    () =>
      targets.map((t) => {
        const on = !t.offline && t.rpcClient.getState() === 'connected'
        const opt = hostObserverOptions(
          query,
          on ? t.rpcClient : null,
          t.pairedHostId,
          { exec: t.exec },
          inputOf(t)
        )
        return { ...opt, ...(on && !open && { enabled: false }), subscribed: open && on }
      }),
    [targets, query, open, inputOf]
  )
  const stamp = useQueries({ queries, combine: combineStamp })
  return useMemo(
    () =>
      new Map(
        targets.length && stamp
          ? targets.flatMap((t) => {
              const d = qc.getQueryData<TData>(
                hostQueryKey(t.pairedHostId, query.family, { exec: t.exec }, inputOf(t))
              )
              return d !== undefined ? [[t.hostKey, d] as const] : []
            })
          : []
      ),
    [targets, stamp, qc, query.family, inputOf]
  )
}

export function useMobilePairedServerMentions(input: {
  open: boolean
  warmed: boolean
  enabled: boolean
  client: RpcClient | null
  hostKey: string | null
  pairedHostId: string | null
  executionHost?: ExecutionHostId
}): readonly MentionBot[] {
  const { open, warmed, enabled, client, hostKey, pairedHostId, executionHost } = input
  const active = warmed && enabled && hostKey !== null && pairedHostId !== null
  const activeEnvId = executionHost ? botMentionServer(executionHost) : null
  const hostGates = useOptionalHostProtocolGates()
  const caps =
    useContext(WorkspaceServerContext)?.desktopCapabilities ??
    hostGates?.hostCapabilities ??
    EMPTY_LIST
  const t = useMobileTranslation()

  const rpcCtx = useOptionalRpcClientContext()
  const [tick, setTick] = useState(0)
  const bump = useCallback(() => setTick((n) => n + 1), [])
  useEffect(() => (active ? rpcCtx?.subscribeAllHosts?.(bump) : undefined), [active, rpcCtx, bump])
  const rawClients = active && rpcCtx ? rpcCtx.getAllClients() : EMPTY_LIST
  const clientsKey = `${tick}:${rawClients.map((e) => `${e.hostId}:${botClientId(e.client)}:${e.client.getState()}`).join('|')}`
  const allClients = useKeptByKey(clientsKey, rawClients)
  useEffect(() => {
    const stops = active ? allClients.map((e) => e.client.onStateChange(bump)) : EMPTY_LIST
    return () => stops.forEach((s) => s())
  }, [active, allClients, bump])

  const pairedClient = !pairedHostId
    ? null
    : !activeEnvId
      ? client
      : (allClients.find((e) => e.hostId === pairedHostId)?.client ??
        client?.requestRoute?.(undefined)?.intermediary ??
        null)
  const feed =
    active && pairedClient && relaysToServers(pairedClient, caps)
      ? relayHostsFeed(pairedClient)
      : null
  const relayHosts = useSyncExternalStore(
    useCallback((l: () => void) => (feed ? feed.observe(l) : NO_UNSUB), [feed]),
    () =>
      feed
        ? (feed.getAllSnapshot() ??
          (pairedClient?.getState() !== 'connected' ? feed.getLastReadSnapshot() : null))
        : null
  )
  useEffect(() => {
    if (open && feed && pairedClient?.getState() === 'connected' && !feed.getAllSnapshot()) {
      void feed.read()
    }
  }, [open, feed, pairedClient])

  const needReverse =
    active && (activeEnvId !== null || allClients.some((e) => e.hostId !== pairedHostId))
  const { data: catalogData } = useQuery({
    queryKey: CATALOG_KEY,
    queryFn: loadCatalogLazy,
    select: toCatalogMap,
    staleTime: 60_000,
    gcTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    enabled: open && needReverse,
    subscribed: open && needReverse
  })
  const catalogById = needReverse && catalogData ? catalogData : EMPTY_MAP
  const serverTargets = useMemo<readonly HostTarget[]>(
    () =>
      active && pairedHostId
        ? buildRelayedServerTargets(pairedHostId, pairedClient, relayHosts)
        : EMPTY_LIST,
    [active, pairedHostId, pairedClient, relayHosts]
  )
  const pairingTargets = useMemo<readonly HostTarget[]>(
    () =>
      needReverse && pairedHostId && clientsKey
        ? buildPairingTargets(pairedHostId, pairedClient, serverTargets, allClients, catalogById)
        : EMPTY_LIST,
    [needReverse, pairedHostId, pairedClient, serverTargets, allClients, clientsKey, catalogById]
  )
  const snapshots = useCrossHostQueryMap(
    pairingTargets,
    pairedServerHostQuery,
    open,
    pairingInputOf
  )
  const activeInstallId =
    (hostKey ? snapshots.get(hostKey)?.read.installationId : null) ??
    hostGates?.hostInstallationId ??
    (client ? (connectionHostStatus(client)?.status.hostDescriptor?.installationId ?? null) : null)

  const remoteSources = useMemo<readonly HostTarget[]>(() => {
    const out =
      active && hostKey && pairedHostId && clientsKey
        ? resolveMobileCrossHostSources({
            hostKey,
            pairedHostId,
            activeEnvId,
            activeInstallId,
            serverTargets,
            pairingTargets,
            snapshots,
            catalogById
          })
        : EMPTY_LIST
    return out.length ? out : EMPTY_LIST
  }, [
    active,
    hostKey,
    pairedHostId,
    activeEnvId,
    activeInstallId,
    serverTargets,
    pairingTargets,
    snapshots,
    catalogById,
    clientsKey
  ])

  const allHostBots = useAllListedHostBots(active)
  const rawCold = useMemo(
    () =>
      remoteSources.filter(
        (s) => !s.offline && s.rpcClient.getState() === 'connected' && !allHostBots.has(s.hostKey)
      ),
    [remoteSources, allHostBots]
  )
  const coldTargets = useKeptByKey(
    rawCold.map((s) => `${s.hostKey}:${botClientId(s.rpcClient)}`).join('\n'),
    rawCold
  )
  useEffect(() => {
    if (!open || !coldTargets.length) {
      return
    }
    let wanted = true
    let i = 0
    const run = async () => {
      while (wanted && i < coldTargets.length) {
        const s = coldTargets[i++]!
        if (feed && s.exec !== LOCAL_EXECUTION_HOST_ID) {
          botRelayFeeds.set(s.rpcClient, feed)
        }
        await readHostBots(s.rpcClient, s.hostKey, undefined, () => wanted)
      }
    }
    Array.from({ length: Math.min(4, coldTargets.length) }, () => void run())
    return () => {
      wanted = false
    }
  }, [open, coldTargets, feed])

  const purposeTargets = useMemo(
    () => remoteSources.filter((s) => (allHostBots.get(s.hostKey)?.length ?? 0) > 0),
    [remoteSources, allHostBots]
  )
  const purposesByHost = useCrossHostQueryMap(
    purposeTargets,
    botPurposesQuery,
    open,
    purposeInputOf
  )

  return useMemo(() => {
    const out = active
      ? remoteSources.flatMap((s) => {
          const purposes = purposesByHost.get(s.hostKey)
          return (allHostBots.get(s.hostKey) ?? EMPTY_LIST).map((b): MentionBot => {
            const saved = purposes?.get(b.id)
            return {
              key: `${s.hostKey}\0${b.id}`,
              id: b.id,
              name: b.name,
              avatar: mobileBotAvatarSource(b),
              paused: b.paused,
              own: false,
              hostLabel: s.hostLabel,
              ...(s.server && { server: s.server }),
              ...(s.client && { client: s.client }),
              ...(s.offline && { hostOffline: true }),
              ...(saved && { purpose: botTemplateText(saved, t) })
            }
          })
        })
      : EMPTY_LIST
    return out.length ? out : EMPTY_LIST
  }, [active, remoteSources, allHostBots, purposesByHost, t])
}
