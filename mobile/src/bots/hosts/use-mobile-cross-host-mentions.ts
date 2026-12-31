// Mobile cross-host `@` mention discovery: 4-slot limiter, geometric batcher, per-host cache, and offline server restore.
import { useEffect, useRef, useState } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID as L,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { botMentionServer } from '#shared/bots/chats/bot-mention-targets'
import { createColdBatchCoalescer } from '#shared/bots/hosts/paired-host-read-limiter'
import { useOptionalHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import { subscribeHostListLoadRevision as subListRev } from '../../host-catalog/host-list-load-sharing'
import type { Translate } from '../../i18n/mobile-i18n'
import { readViewBase } from '../../query/host-read-client'
import { connectionHostStatus } from '../../query/host-status-query'
import { useOptionalRpcClientContext } from '../../transport/connection/rpc-client-context-contract'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { relaysToServers } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import {
  relayHostsFeed,
  type RelayHostsFeed
} from '../../worktree/execution-hosts/relay-hosts-feed'
import { subscribeHostBots } from '../core/host-bot-store'
import { botClientId } from '../core/host-bots-read'
import { readKeptMentionBotListings } from './kept-mention-bot-listings'
import {
  keptBotsGeneration,
  keptBotsRevoked,
  subscribeKeptBotsFence
} from './kept-server-bot-listings'
import * as h from './mobile-cross-host-purposes'
import { mergeCrossHostMentionSources, type HostTarget } from './paired-server-host-query'

type Feed = RelayHostsFeed | null
export function useMobileCrossHostMentions(p: {
  open: boolean
  enabled: boolean
  client: RpcClient | null
  hostKey: string | null
  pairedHostId: string | null
  executionHost?: ExecutionHostId
  t: Translate
}) {
  const { open, enabled, client, hostKey, pairedHostId, t, executionHost: exec = L } = p
  const [rpcCtx, gates] = [useOptionalRpcClientContext(), useOptionalHostProtocolGates()]
  const ok = enabled && client && hostKey && pairedHostId
  const scopeKey = ok ? `${pairedHostId}\0${hostKey}\0${botClientId(client)}\0${exec}` : ''
  const [published, setPublished] = useState(h.EMPTY_CROSS_HOST)
  const stateRef = useRef<ReturnType<typeof h.emptyScope> | null>(null)
  const readerRef = useRef<symbol | null>(null)
  const [refs, reprojRef] = [useRef({ t, gates }), useRef<(() => void) | null>(null)]
  useEffect(() => void ((refs.current = { t, gates }), reprojRef.current?.()), [t, gates])
  useEffect(() => {
    const clr = () => ((readerRef.current = null), (stateRef.current = null))
    if (!scopeKey) {
      return void clr()
    }
    const id = (readerRef.current = Symbol())
    const drop = () => setPublished((p) => (p.scopeKey === scopeKey ? h.EMPTY_CROSS_HOST : p))
    return (h.crossHostReader(id), () => (clr(), h.crossHostReader(id, null), drop()))
  }, [scopeKey])
  useEffect(() => {
    if (!open || !scopeKey || !client || !hostKey || !pairedHostId) {
      return
    }
    const curSt = stateRef.current
    const st = curSt?.scopeKey === scopeKey ? curSt : (stateRef.current = h.emptyScope(scopeKey))
    const inter = readViewBase(client).requestRoute?.(undefined)?.intermediary
    const fb = rpcCtx?.getAllClients().find((e) => e.hostId === pairedHostId)?.client
    const [env, dk] = [botMentionServer(exec), exec === L ? client : (inter ?? fb ?? null)]
    let [alive, seq, inFlight] = [true, 0, 0]
    const [busy, started, dirty] = [new Set<string>(), new Set<string>(), new Set<string>()]
    const restoredChecked = new Map<string, string>()
    let fenceGen = keptBotsGeneration(pairedHostId)
    const publish = () => {
      if (!alive) {
        return
      }
      const entries = [...st.byKey.keys()]
        .map((k) => st.staged.get(k))
        .filter((e): e is h.StagedHost => Boolean(e?.mentionBots.length))
      const prev = st.published
      const same = prev.scopeKey === scopeKey && entries.length === prev.entries.length
      if (same && entries.every((e, i) => e === prev.entries[i])) {
        return
      }
      const [bots, slices] = [entries.flatMap((e) => e.mentionBots), entries.map((e) => e.slice)]
      setPublished((st.published = { scopeKey, bots, slices, entries }))
    }
    const gT = () => refs.current.t
    const okS = (s: HostTarget, f = feedOf()) =>
      h.syncCachedHost(st.staged, s, f, gT(), true).changed
    const c = createColdBatchCoalescer({ onFlush: publish })
    const dkCaps = () => (dk ? connectionHostStatus(dk)?.status.capabilities : undefined)
    const caps = () => refs.current.gates?.hostCapabilities ?? dkCaps() ?? []
    const feedOf = () =>
      dk && (env !== null || relaysToServers(dk, caps())) ? relayHostsFeed(dk) : null
    const reconcile = (
      srcs: readonly HostTarget[],
      feed: Feed,
      run: number,
      meta:
        | {
            partial: true
            activeInstallId: string | null
            peers: ReadonlyMap<string, boolean>
            peerFp: string | null
          }
        | {
            partial: false
            clients: readonly HostTarget[]
            peerFp: string | null
          }
    ) => {
      let imm = false
      const live = () => alive && seq === run
      if (!meta.partial) {
        st.clients = env === null ? meta.clients.filter((c) => c.exec === L) : []
        st.clientsFp = env === null ? meta.peerFp : null
      } else if (st.clientsFp !== meta.peerFp) {
        st.clients = []
        st.clientsFp = null
      }
      const incoming = meta.partial ? new Set(srcs.map((s) => s.hostKey)) : null
      const clientSources =
        meta.partial && st.clientsFp === meta.peerFp
          ? st.clients.flatMap((c) => {
              if (c.exec !== L) {
                return []
              }
              const up = meta.peers.get(`${c.pairedHostId}\0${botClientId(c.rpcClient)}`)
              const nextC = up === undefined ? null : up === !c.offline ? c : { ...c, offline: !up }
              return nextC && h.hasCachedHost(st.staged, nextC, feed) ? [nextC] : []
            })
          : []
      const next = meta.partial
        ? mergeCrossHostMentionSources({
            activeHostKey: hostKey,
            activeInstallationId: meta.activeInstallId,
            serverSources: srcs,
            clientSources
          })
        : srcs
      st.byKey = new Map(next.map((s) => [s.hostKey, s]))
      st.staged.forEach((_v, k) => void (!st.byKey.has(k) && ((imm = true), st.staged.delete(k))))
      const coldRestore: HostTarget[] = []
      for (const s of next) {
        const preserved = Boolean(incoming && !incoming.has(s.hostKey))
        const r = h.syncCachedHost(st.staged, s, feed, refs.current.t, preserved)
        imm = imm || r.changed
        if (
          !meta.partial &&
          s.offline &&
          s.restorableOffline &&
          s.server &&
          s.exec !== L &&
          s.installationId &&
          !st.staged.has(s.hostKey) &&
          restoredChecked.get(s.hostKey) !== s.installationId
        ) {
          coldRestore.push(s)
        }
        if (preserved || !r.fetch || started.has(r.jobId)) {
          continue
        }
        void (started.add(r.jobId), busy.add(s.hostKey), (inFlight += 1))
        void h.fetchAndStageHost(st.staged, s, feed, gT, live).then((o) => {
          if (!live()) {
            return
          }
          void (busy.delete(s.hostKey), (inFlight = Math.max(0, inFlight - 1)))
          const a = o === 'staged' || o === 'empty'
          const rep = dirty.delete(s.hostKey) && okS(s, feed)
          void ((o === 'flush' || rep) && publish())
          void (a ? c.noteArrival(inFlight, o === 'staged' ? 1 : 0) : !inFlight && c.drain())
        })
      }
      if (coldRestore.length > 0 && dk?.getState() !== 'auth-failed') {
        const reqs = coldRestore.map((s) => ({
          exec: s.exec,
          installationId: s.installationId!
        }))
        void readKeptMentionBotListings(pairedHostId, reqs).then((res) => {
          if (!live() || res.status !== 'ok') {
            return
          }
          let stagedAny = false
          for (const s of coldRestore) {
            const cur = st.byKey.get(s.hostKey)
            if (
              !cur ||
              !cur.installationId ||
              cur.installationId !== s.installationId ||
              !cur.offline ||
              !cur.restorableOffline
            ) {
              continue
            }
            restoredChecked.set(cur.hostKey, cur.installationId)
            const kept = res.byExec.get(cur.exec)
            if (kept?.length && h.stageRestoredHost(st.staged, cur, feed, kept, gT())) {
              stagedAny = true
            }
          }
          if (stagedAny) {
            publish()
          }
        })
      }
      void ((imm || (!meta.partial && inFlight === 0)) && publish())
    }
    const runTopology = async () => {
      const [run, feed] = [++seq, feedOf()]
      const wanted = () => alive && seq === run
      void (busy.clear(), started.clear(), dirty.clear(), (inFlight = 0), c.reset())
      const clients = rpcCtx?.getAllClients() ?? []
      const peerFp =
        clients.find(
          (e) => e.hostId === pairedHostId && (!dk || botClientId(e.client) === botClientId(dk))
        )?.pairedPeerFingerprint ?? null
      if (st.clientsFp !== peerFp) {
        st.clients = []
        st.clientsFp = null
      }
      const up = (id: string) => rpcCtx?.getState(id) === 'connected'
      const others = clients
        .filter((e) => e.hostId !== pairedHostId)
        .map((e) => ({ ...e, connected: up(e.hostId) }))
      const inst = refs.current.gates?.hostInstallationId ?? null
      const activeInstallId =
        inst ?? connectionHostStatus(client)?.status.hostDescriptor?.installationId ?? null
      const peers = new Map(
        others.map((o) => [`${o.hostId}\0${botClientId(o.client)}`, o.connected])
      )
      const args = [client, dk, hostKey, pairedHostId, env, inst, peerFp] as const
      const ctx = [feed, caps(), others, readerRef.current] as const
      const onE = (tList: readonly HostTarget[]) =>
        void (
          tList.length > 0 &&
          reconcile(tList, feed, run, { partial: true, activeInstallId, peers, peerFp })
        )
      const resolved = await h.resolveCrossHostTopology(args, ctx, wanted, onE)
      void (
        resolved &&
        wanted() &&
        reconcile(resolved.sources, feed, run, {
          partial: false,
          clients: resolved.clients,
          peerFp
        })
      )
    }
    const ps = new Map<string, () => void>()
    const syncSubs = (rc = rpcCtx) => {
      const ids = new Set(rc?.getAllClients().map((e) => e.hostId))
      ps.forEach((u, id) => void (!ids.has(id) && (u(), ps.delete(id))))
      ids.forEach((i) => void (rc && !ps.has(i) && ps.set(i, rc.subscribeHostState(i, trigger))))
    }
    const trigger = () => void (alive && (syncSubs(), runTopology()))
    reprojRef.current = () => void (alive && h.reprojectScope(st, gT()) && publish())
    const f0 = feedOf()
    const onBots = (key?: string) => {
      const s = alive && key ? st.byKey.get(key) : undefined
      void (s && (busy.has(s.hostKey) ? dirty.add(s.hostKey) : okS(s) && publish()))
    }
    const onFence = () => {
      if (!alive) {
        return
      }
      if (keptBotsRevoked(pairedHostId) || keptBotsGeneration(pairedHostId) !== fenceGen) {
        fenceGen = keptBotsGeneration(pairedHostId)
        restoredChecked.clear()
        let dropped = false
        st.staged.forEach((v, k) => {
          if (v.restored) {
            st.staged.delete(k)
            dropped = true
          }
        })
        if (dropped) {
          publish()
        }
      }
    }
    const unsubs = [
      ...(f0 && dk ? [h.watchRelayFeed(f0, trigger), dk.onStateChange(trigger)] : []),
      ...(rpcCtx ? [rpcCtx.subscribeAllHosts(trigger), subListRev(trigger)] : []),
      subscribeHostBots(onBots),
      subscribeKeptBotsFence(onFence),
      () => ((reprojRef.current = null), ps.forEach((u) => u()), ps.clear())
    ]
    void (syncSubs(), runTopology())
    return () => ((alive = false), (seq += 1), c.reset(), unsubs.forEach((f) => f()))
  }, [open, scopeKey, client, hostKey, pairedHostId, exec, rpcCtx])
  return published.scopeKey === scopeKey ? published : h.EMPTY_CROSS_HOST
}
