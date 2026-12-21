// Event-driven cross-host `@` bot discovery on mobile: zero closed-menu observers, bounded cold queue (<=4),
// source + installation validated listings, and zero rebuilds/maps/RPCs on unchanged warm `@` reopens.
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

export function useMobilePairedServerMentions(input: {
  open: boolean
  warmed: boolean
  enabled: boolean
  client: RpcClient | null
  hostKey: string | null
  pairedHostId: string | null
  executionHost?: ExecutionHostId
  reserveSlot?: boolean
}): readonly MentionBot[] {
  const { open, warmed, enabled, client, hostKey, pairedHostId: pid, executionHost: exec } = input
  const scope = enabled && hostKey && pid ? `${hostKey}\0${pid}\0${exec ?? ''}` : ''
  const live = open && scope !== ''
  const envId = exec ? botMentionServer(exec) : null
  const gates = useOptionalHostProtocolGates()
  const ctxCaps = useContext(WorkspaceServerContext)?.desktopCapabilities ?? gates?.hostCapabilities
  const t = useMobileTranslation()
  const qc = useQueryClient()

  const cli = useLiveMentionClients(live, pid, envId, client)
  const caps = ctxCaps ?? cli.caps ?? EMPTY
  const feed =
    live && cli.paired && relaysToServers(cli.paired, caps) ? relayHostsFeed(cli.paired) : null
  const subFeed = useCallback((l: () => void) => (feed ? feed.observe(l) : NO_SUB()), [feed])
  const liveRelays = useSyncExternalStore(
    subFeed,
    () => (feed ? feed.getAllSnapshot() : null),
    () => null
  )
  const [kept, setKept] = useState<{
    scope: string
    hosts: readonly MobileRelayHost[] | null
    ready: boolean
  }>({
    scope: '',
    hosts: null,
    ready: false
  })
  const curHosts = live ? (liveRelays ?? (feed ? feed.getLastReadSnapshot() : null)) : null
  const curReady = live && cli.conn && liveRelays !== null
  if (live && (kept.scope !== scope || kept.hosts !== curHosts || kept.ready !== curReady)) {
    setKept({ scope, hosts: curHosts, ready: curReady })
  }
  const relays = live ? curHosts : kept.hosts
  const ready = live ? curReady : kept.ready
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
  const purposeTargets = useMemo(() => {
    const out = sources.filter((_, i) => (lists[i]?.length ?? 0) > 0)
    return out.length ? out : EMPTY
  }, [sources, lists])
  const purposes = useCrossHostQueryMap(
    live,
    purposeTargets,
    botPurposesQuery,
    queue.purposeInputOf
  )

  const qRef = useRef<queue.BoundedMentionQueue | null>(null)
  useEffect(() => {
    if (!live) {
      return
    }
    const q = (qRef.current ??= queue.createBoundedMentionQueue())
    q.setActive(true)
    return () => q.setActive(false)
  }, [live, scope])
  const cap = input.reserveSlot ? 3 : 4
  useEffect(() => {
    if (live) {
      queue.syncBoundedMentionQueue(
        (qRef.current ??= queue.createBoundedMentionQueue()),
        qc,
        feed,
        pairings,
        sources,
        lists,
        purposeTargets,
        cap
      )
    }
  }, [live, qc, feed, pairings, sources, lists, purposeTargets, snaps, purposes, cap])

  const bots = useMemo(
    () => queue.projectRemoteMentionBots(sources, lists, purposes, t),
    [sources, lists, purposes, t]
  )
  return live || (warmed && scope && kept.scope === scope) ? bots : EMPTY
}
