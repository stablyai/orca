// Event-driven cross-host `@` bot discovery on mobile with bounded 4-slot cold queue.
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
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import type { MobileRelayHost } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { useOptionalHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { relaysToServers } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { relayHostsFeed } from '../worktree/execution-hosts/relay-hosts-feed'
import { WorkspaceServerContext } from '../worktree/execution-hosts/workspace-server-context'
import * as queue from './mobile-paired-server-mention-queue'
import * as paired from './paired-server-host-query'
import { botPurposesQuery } from './use-bot-purposes'
import {
  useCrossHostBotLists,
  useCrossHostQueryMap,
  useLiveMentionClients,
  usePublicMentionCatalog
} from './use-cross-host-mention-observers'
import type { MentionBot } from '../session/native-chat/composer/menus/use-mobile-native-chat-mention-bots'

const EMPTY: readonly never[] = []
const NO_SUB = () => () => {}
type Kept = { scope: string; hosts: readonly MobileRelayHost[] | null; ready: boolean }
type Input = {
  open: boolean
  warmed: boolean
  enabled: boolean
  client: RpcClient | null
  hostKey: string | null
  pairedHostId: string | null
  executionHost?: ExecutionHostId
  readActive?: boolean
  activePurposes?: string | null
}

export function useMobilePairedServerMentions(input: Input): readonly MentionBot[] {
  const { open, warmed, enabled, client, hostKey, pairedHostId: pid, executionHost: exec } = input
  const scope = enabled && hostKey && pid ? `${hostKey}\0${pid}\0${exec ?? ''}` : ''
  const live = open && scope !== ''
  const envId = exec ? botMentionServer(exec) : null
  const gates = useOptionalHostProtocolGates()
  const ctxCaps = useContext(WorkspaceServerContext)?.desktopCapabilities ?? gates?.hostCapabilities
  const [t, qc] = [useMobileTranslation(), useQueryClient()]
  const cli = useLiveMentionClients(live, pid, envId, client)
  const caps = ctxCaps ?? cli.caps ?? EMPTY
  const feed =
    live && cli.paired && relaysToServers(cli.paired, caps) ? relayHostsFeed(cli.paired) : null
  const subFeed = useCallback((l: () => void) => (feed ? feed.observe(l) : NO_SUB()), [feed])
  const liveRelays = useSyncExternalStore(
    subFeed,
    () => feed?.getAllSnapshot() ?? null,
    () => null
  )
  const [kept, setKept] = useState<Kept>({ scope: '', hosts: null, ready: false })
  const curHosts = live ? (liveRelays ?? feed?.getLastReadSnapshot() ?? null) : null
  const curReady = live && cli.conn && liveRelays !== null
  if (live && (kept.scope !== scope || kept.hosts !== curHosts || kept.ready !== curReady)) {
    setKept({ scope, hosts: curHosts, ready: curReady })
  }
  const [relays, ready] = live ? [curHosts, curReady] : [kept.hosts, kept.ready]
  useEffect(() => {
    if (live && feed && cli.conn && !feed.getAllSnapshot()) {
      void feed.read()
    }
  }, [live, feed, cli.conn, cli.epoch])
  const rev = envId !== null || cli.entries.some((e) => e.hostId !== pid)
  const cat = usePublicMentionCatalog(live && rev)
  const servers = useMemo<readonly paired.HostTarget[]>(
    () =>
      pid && cli.paired && relays?.length
        ? paired.buildRelayedServerTargets(pid, cli.paired, relays, ready, caps)
        : EMPTY,
    [pid, cli.paired, relays, ready, caps]
  )
  const pairings = useMemo<readonly paired.HostTarget[]>(
    () =>
      rev && pid && (cli.paired || cli.entries.length)
        ? paired.buildPairingTargets(pid, cli.paired, servers, cli.entries, cat, cli.conn)
        : EMPTY,
    [rev, pid, cli, servers, cat]
  )
  const snaps = useCrossHostQueryMap(
    live,
    pairings,
    paired.pairedServerHostQuery,
    queue.pairingInputOf,
    queue.acceptPairing
  )
  const inst =
    (hostKey ? snaps.get(hostKey)?.read.installationId : null) ??
    gates?.hostInstallationId ??
    cli.inst
  const sources = useMemo<readonly paired.HostTarget[]>(() => {
    if (!hostKey || !pid || (!servers.length && !pairings.length)) {
      return EMPTY
    }
    const out = paired.resolveMobileCrossHostSources({
      hostKey,
      pairedHostId: pid,
      activeEnvId: envId,
      activeInstallId: inst,
      serverTargets: servers,
      pairingTargets: pairings,
      snapshots: snaps,
      catalogById: cat
    })
    return out.length ? out : EMPTY
  }, [hostKey, pid, envId, inst, servers, pairings, snaps, cat])
  const lists = useCrossHostBotLists(live, sources)
  const pTargets = useMemo(() => {
    const out = sources.filter((_, i) => (lists[i]?.length ?? 0) > 0)
    return out.length ? out : EMPTY
  }, [sources, lists])
  const purposes = useCrossHostQueryMap(live, pTargets, botPurposesQuery, queue.purposeInputOf)
  const qRef = useRef<queue.BoundedMentionQueue | null>(null)
  useEffect(() => {
    if (live) {
      const q = (qRef.current ??= queue.createBoundedMentionQueue())
      q.setActive(true)
      return () => q.setActive(false)
    }
  }, [live, scope])
  const { readActive, activePurposes } = input
  const act = useMemo(
    () =>
      client && hostKey && pid && (readActive || activePurposes != null)
        ? { client, hostKey, pid, exec: exec ?? LOCAL_EXECUTION_HOST_ID, list: !!readActive }
        : null,
    [client, hostKey, pid, exec, readActive, activePurposes]
  )
  useEffect(() => {
    if (live) {
      const q = (qRef.current ??= queue.createBoundedMentionQueue())
      queue.syncBoundedMentionQueue(q, qc, feed, pairings, sources, lists, pTargets, act)
    }
  }, [live, qc, feed, pairings, sources, lists, pTargets, snaps, purposes, act, cli.epoch])
  const bots = useMemo(
    () => queue.projectRemoteMentionBots(sources, lists, purposes, t),
    [sources, lists, purposes, t]
  )
  return live || (warmed && scope && kept.scope === scope) ? bots : EMPTY
}
