// Event-driven cross-host `@` bot discovery on mobile: zero closed-menu observers, bounded cold queue (<=4),
// source-validated listings, and zero RPCs / clones / rebuilds on warm `@` opens.
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { botMentionServer } from '../../../src/shared/bots/bot-mention-targets'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { useOptionalHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { connectionHostStatus } from '../query/host-status-query'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { relaysToServers } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { relayHostsFeed } from '../worktree/execution-hosts/relay-hosts-feed'
import { WorkspaceServerContext } from '../worktree/execution-hosts/workspace-server-context'
import { readListedHostBotsForSource, subscribeHostBots } from './host-bot-store'
import type { PhoneBot } from './host-bots-operations'
import { botListSource } from './host-bots-read'
import {
  createBoundedMentionQueue,
  mentionListSignature,
  pairingInputOf,
  projectRemoteMentionBots,
  purposeInputOf,
  syncBoundedMentionQueue,
  type BoundedMentionQueue
} from './mobile-paired-server-mention-queue'
import {
  buildPairingTargets,
  buildRelayedServerTargets,
  pairedServerHostQuery,
  resolveMobileCrossHostSources,
  type HostTarget
} from './paired-server-host-query'
import { botPurposesQuery } from './use-bot-purposes'
import {
  useCrossHostQueryMap,
  useLiveMentionClients,
  usePublicMentionCatalog
} from './use-cross-host-mention-observers'
import type { MentionBot } from '../session/native-chat/composer/menus/use-mobile-native-chat-mention-bots'

const EMPTY_LIST: readonly never[] = []
const NO_SUB = () => () => {}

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
  const scope =
    enabled && hostKey && pairedHostId ? `${hostKey}\0${pairedHostId}\0${executionHost ?? ''}` : ''
  const live = open && scope !== ''
  const activeEnvId = executionHost ? botMentionServer(executionHost) : null
  const hostGates = useOptionalHostProtocolGates()
  const contextCaps =
    useContext(WorkspaceServerContext)?.desktopCapabilities ?? hostGates?.hostCapabilities
  const t = useMobileTranslation()
  const qc = useQueryClient()

  const clients = useLiveMentionClients(live, pairedHostId, activeEnvId, client)
  const caps =
    contextCaps ??
    (live && clients.pairedClient
      ? connectionHostStatus(clients.pairedClient)?.status.capabilities
      : undefined) ??
    EMPTY_LIST
  const feed =
    live && clients.pairedClient && relaysToServers(clients.pairedClient, caps)
      ? relayHostsFeed(clients.pairedClient)
      : null
  const subFeed = useCallback((l: () => void) => (feed ? feed.observe(l) : NO_SUB()), [feed])
  const relayHosts = useSyncExternalStore(
    subFeed,
    () => (feed ? (feed.getAllSnapshot() ?? feed.getLastReadSnapshot()) : null),
    () => null
  )
  useEffect(() => {
    if (live && feed && clients.pairedConnected && !feed.getAllSnapshot()) {
      void feed.read()
    }
  }, [live, feed, clients.pairedConnected, clients.pairedEpoch])

  const needReverse =
    live && (activeEnvId !== null || clients.entries.some((e) => e.hostId !== pairedHostId))
  const catalogById = usePublicMentionCatalog(needReverse)

  const serverTargets = useMemo<readonly HostTarget[]>(
    () =>
      live && pairedHostId
        ? buildRelayedServerTargets(
            pairedHostId,
            clients.pairedClient,
            relayHosts,
            clients.pairedConnected,
            caps
          )
        : EMPTY_LIST,
    [live, pairedHostId, clients.pairedClient, relayHosts, clients.pairedConnected, caps]
  )
  const pairingTargets = useMemo<readonly HostTarget[]>(
    () =>
      needReverse && pairedHostId
        ? buildPairingTargets(
            pairedHostId,
            clients.pairedClient,
            serverTargets,
            clients.entries,
            catalogById,
            clients.pairedConnected
          )
        : EMPTY_LIST,
    [needReverse, pairedHostId, clients, serverTargets, catalogById]
  )
  const snapshots = useCrossHostQueryMap(
    live,
    pairingTargets,
    pairedServerHostQuery,
    pairingInputOf
  )
  const activeInstallId =
    (live && hostKey ? snapshots.get(hostKey)?.read.installationId : null) ??
    hostGates?.hostInstallationId ??
    (live && client
      ? (connectionHostStatus(client)?.status.hostDescriptor?.installationId ?? null)
      : null)

  const remoteSources = useMemo<readonly HostTarget[]>(() => {
    const out =
      live && hostKey && pairedHostId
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
    live,
    hostKey,
    pairedHostId,
    activeEnvId,
    activeInstallId,
    serverTargets,
    pairingTargets,
    snapshots,
    catalogById
  ])

  const readRemoteLists = useMemo(() => {
    let prev: readonly (readonly PhoneBot[] | undefined)[] = EMPTY_LIST
    return () => {
      if (!live || !remoteSources.length) {
        return EMPTY_LIST
      }
      const next = remoteSources.map((s) =>
        readListedHostBotsForSource(s.hostKey, botListSource(s.rpcClient))
      )
      return next.length === prev.length && next.every((v, i) => v === prev[i])
        ? prev
        : (prev = next)
    }
  }, [live, remoteSources])
  const remoteLists = useSyncExternalStore(
    live && remoteSources.length > 0 ? subscribeHostBots : NO_SUB,
    readRemoteLists,
    () => EMPTY_LIST
  )

  const purposeTargets = useMemo(() => {
    const out =
      live && remoteSources.length
        ? remoteSources.filter((_, i) => (remoteLists[i]?.length ?? 0) > 0)
        : EMPTY_LIST
    return out.length ? out : EMPTY_LIST
  }, [live, remoteSources, remoteLists])
  const purposesByHost = useCrossHostQueryMap(
    live,
    purposeTargets,
    botPurposesQuery,
    purposeInputOf
  )

  const queueRef = useRef<BoundedMentionQueue | null>(null)
  useEffect(() => {
    if (!live) {
      return
    }
    const q = (queueRef.current ??= createBoundedMentionQueue())
    q.active = true
    q.openGen += 1
    q.attempted.clear()
    q.pending.clear()
    return () => {
      q.active = false
      q.openGen += 1
      q.pending.clear()
    }
  }, [live, scope])
  useEffect(() => {
    if (live) {
      syncBoundedMentionQueue((queueRef.current ??= createBoundedMentionQueue()), {
        qc,
        feed,
        pairingTargets,
        remoteSources,
        remoteLists,
        purposeTargets
      })
    }
  }, [
    live,
    qc,
    feed,
    pairingTargets,
    remoteSources,
    remoteLists,
    purposeTargets,
    snapshots,
    purposesByHost
  ])

  const computed = useMemo(
    () =>
      live ? projectRemoteMentionBots(remoteSources, remoteLists, purposesByHost, t) : EMPTY_LIST,
    [live, remoteSources, remoteLists, purposesByHost, t]
  )
  const [retained, setRetained] = useState<{
    scope: string
    bots: readonly MentionBot[]
    sig: string
  }>({ scope: '', bots: EMPTY_LIST, sig: '' })
  const kept = warmed && scope && retained.scope === scope ? retained.bots : EMPTY_LIST
  const sig = useMemo(() => (live ? mentionListSignature(computed) : ''), [live, computed])
  const same = live && retained.scope === scope && retained.sig === sig
  const result = live ? (same ? kept : computed) : kept
  useEffect(() => {
    if (live && !same) {
      setRetained({ scope, bots: computed, sig })
    }
  }, [live, scope, computed, sig, same])
  return result
}
