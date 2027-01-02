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
import { keptBotsGeneration, keptBotsRevoked, subscribeKeptBotsFence } from './kept-bots-fence'
import * as h from './mobile-cross-host-purposes'
import { mergeCrossHostMentionSources, type HostTarget } from './paired-server-host-query'

type Feed = RelayHostsFeed | null
// `unread`: listed as ready, but its last read got no answer.
const isAway = (s: HostTarget, unread: ReadonlySet<string>) =>
  s.offline ? s.restorableOffline : unread.has(s.hostKey)
const isUncheckedAway = (st: h.ScopeState, s: HostTarget, unread: ReadonlySet<string>) =>
  Boolean(
    isAway(s, unread) &&
    s.server &&
    s.exec !== L &&
    s.installationId &&
    !st.staged.has(s.hostKey) &&
    st.restoredChecked.get(s.hostKey) !== s.installationId
  )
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
  const stateRef = useRef<h.ScopeState | null>(null)
  const readerRef = useRef<symbol | null>(null)
  const [refs, reprojRef] = [useRef({ t, gates }), useRef<(() => void) | null>(null)]
  useEffect(() => void ((refs.current = { t, gates }), reprojRef.current?.()), [t, gates])
  const publishSt = (st: h.ScopeState) => {
    const entries = [...st.byKey.keys()]
      .map((k) => st.staged.get(k))
      .filter((e): e is h.StagedHost => Boolean(e?.mentionBots.length))
    const prev = st.published
    const same = prev.scopeKey === scopeKey && entries.length === prev.entries.length
    if (same && entries.every((e, i) => e === prev.entries[i])) {
      return
    }
    const [bots, slices] = [entries.flatMap((e) => e.mentionBots), entries.map((e) => e.slice)]
    const sameRoster =
      same &&
      entries.every(
        (e, i) => e.hostKey === prev.entries[i].hostKey && e.bots === prev.entries[i].bots
      )
    const roster = sameRoster
      ? prev.roster
      : entries.length === 0
        ? h.EMPTY_CROSS_HOST.roster
        : entries.map((e) => ({ hostKey: e.hostKey, bots: e.bots }))
    setPublished((st.published = { scopeKey, bots, slices, entries, roster }))
  }
  const purgeRevoked = (st: h.ScopeState, hostId: string) => {
    const gen = keptBotsGeneration(hostId)
    if (!keptBotsRevoked(hostId) && st.revocationGen === gen) {
      return false
    }
    void ((st.revocationGen = gen), st.restoredChecked.clear(), (st.restoreInFlight = null))
    let dropped = false
    st.staged.forEach((v, k) => void (v.restored && (st.staged.delete(k), (dropped = true))))
    return dropped
  }
  useEffect(() => {
    const clr = () => ((readerRef.current = null), (stateRef.current = null))
    if (!scopeKey || !pairedHostId) {
      return void clr()
    }
    const id = (readerRef.current = Symbol())
    const drop = () => setPublished((p) => (p.scopeKey === scopeKey ? h.EMPTY_CROSS_HOST : p))
    const offFence = subscribeKeptBotsFence(() => {
      const st = stateRef.current
      void (st?.scopeKey === scopeKey && purgeRevoked(st, pairedHostId) && publishSt(st))
    })
    return (h.crossHostReader(id), () => (offFence(), clr(), h.crossHostReader(id, null), drop()))
  }, [scopeKey, pairedHostId])
  useEffect(() => {
    if (!open || !scopeKey || !client || !hostKey || !pairedHostId) {
      return
    }
    const curSt = stateRef.current
    const st =
      curSt?.scopeKey === scopeKey
        ? curSt
        : (stateRef.current = h.emptyScope(scopeKey, keptBotsGeneration(pairedHostId)))
    void (purgeRevoked(st, pairedHostId) && publishSt(st))
    const inter = readViewBase(client).requestRoute?.(undefined)?.intermediary
    const fb = rpcCtx?.getAllClients().find((e) => e.hostId === pairedHostId)?.client
    const [env, dk] = [botMentionServer(exec), exec === L ? client : (inter ?? fb ?? null)]
    let [alive, seq, inFlight] = [true, 0, 0]
    const [busy, started, dirty] = [new Set<string>(), new Set<string>(), new Set<string>()]
    const unread = new Set<string>()
    const publish = () => void (alive && publishSt(st))
    const gT = () => refs.current.t
    const okS = (s: HostTarget, f = feedOf()) =>
      h.syncCachedHost(st.staged, s, f, gT(), true).changed
    const c = createColdBatchCoalescer({ onFlush: publish })
    const dkCaps = () => (dk ? connectionHostStatus(dk)?.status.capabilities : undefined)
    const caps = () => refs.current.gates?.hostCapabilities ?? dkCaps() ?? []
    const feedOf = () =>
      dk && (env !== null || relaysToServers(dk, caps())) ? relayHostsFeed(dk) : null
    const startColdRestore = () => {
      if (
        !alive ||
        st.restoreInFlight ||
        dk?.getState() === 'auth-failed' ||
        keptBotsRevoked(pairedHostId) ||
        keptBotsGeneration(pairedHostId) !== st.revocationGen
      ) {
        return
      }
      const targets = [...st.byKey.values()].filter((s) => isUncheckedAway(st, s, unread))
      if (!targets.length) {
        return
      }
      const startGen = st.revocationGen
      const reqs = targets.map((s) => ({ exec: s.exec, installationId: s.installationId! }))
      let flight!: Promise<void>
      flight = readKeptMentionBotListings(pairedHostId, reqs)
        .then((byExec) => {
          if (st.restoreInFlight !== flight) {
            return
          }
          st.restoreInFlight = null
          if (
            !alive ||
            stateRef.current !== st ||
            keptBotsRevoked(pairedHostId) ||
            keptBotsGeneration(pairedHostId) !== startGen ||
            !byExec
          ) {
            return
          }
          let stagedAny = false
          const feed = feedOf()
          for (const s of targets) {
            const cur = st.byKey.get(s.hostKey)
            if (
              !cur?.installationId ||
              cur.installationId !== s.installationId ||
              !isAway(cur, unread)
            ) {
              continue
            }
            st.restoredChecked.set(cur.hostKey, cur.installationId)
            const kept = byExec.get(cur.exec)
            if (kept?.length && h.stageRestoredHost(st.staged, cur, feed, kept, gT())) {
              stagedAny = true
            }
          }
          void (stagedAny && publish())
          const asked = new Set(targets.map((s) => `${s.hostKey}\0${s.installationId}`))
          if (
            [...st.byKey.values()].some(
              (cur) =>
                isUncheckedAway(st, cur, unread) &&
                !asked.has(`${cur.hostKey}\0${cur.installationId}`)
            )
          ) {
            startColdRestore()
          }
        })
        .catch(() => void (st.restoreInFlight === flight && (st.restoreInFlight = null)))
      st.restoreInFlight = flight
    }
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
      st.restoredChecked.forEach((_v, k) => void (!st.byKey.has(k) && st.restoredChecked.delete(k)))
      for (const s of next) {
        void ((!s.offline || !s.restorableOffline) && st.restoredChecked.delete(s.hostKey))
        const preserved = Boolean(incoming && !incoming.has(s.hostKey))
        const r = h.syncCachedHost(st.staged, s, feed, refs.current.t, preserved)
        imm = imm || r.changed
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
          void (o === 'unread' && (unread.add(s.hostKey), startColdRestore()))
          void (a ? c.noteArrival(inFlight, o === 'staged' ? 1 : 0) : !inFlight && c.drain())
        })
      }
      void (!meta.partial && startColdRestore())
      void ((imm || (!meta.partial && inFlight === 0)) && publish())
    }
    const runTopology = async () => {
      const [run, feed] = [++seq, feedOf()]
      const wanted = () => alive && seq === run
      void (busy.clear(), started.clear(), dirty.clear(), unread.clear(), (inFlight = 0), c.reset())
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
    const unsubs = [
      ...(f0 && dk ? [h.watchRelayFeed(f0, trigger), dk.onStateChange(trigger)] : []),
      ...(rpcCtx ? [rpcCtx.subscribeAllHosts(trigger), subListRev(trigger)] : []),
      subscribeHostBots(onBots),
      () => ((reprojRef.current = null), ps.forEach((u) => u()), ps.clear())
    ]
    void (syncSubs(), runTopology())
    return () => (
      (alive = false),
      (seq += 1),
      (st.restoreInFlight = null),
      c.reset(),
      unsubs.forEach((f) => f())
    )
  }, [open, scopeKey, client, hostKey, pairedHostId, exec, rpcCtx])
  return published.scopeKey === scopeKey ? published : h.EMPTY_CROSS_HOST
}
