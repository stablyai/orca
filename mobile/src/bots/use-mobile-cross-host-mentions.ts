// Live-only mobile cross-host `@` mention discovery: 4-slot limiter, geometric batcher, per-host cache.
import { useEffect, useRef, useState } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { botMentionServer } from '../../../src/shared/bots/bot-mention-targets'
import { createColdBatchCoalescer } from '../../../src/shared/bots/paired-host-read-limiter'
import { useOptionalHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'
import { subscribeHostListLoadRevision } from '../host-catalog/host-list-load-sharing'
import type { Translate } from '../i18n/mobile-i18n'
import { readViewBase } from '../query/host-read-client'
import { connectionHostStatus } from '../query/host-status-query'
import { useOptionalRpcClientContext } from '../transport/connection/rpc-client-context-contract'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { relaysToServers } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { relayHostsFeed, type RelayHostsFeed } from '../worktree/execution-hosts/relay-hosts-feed'
import { subscribeHostBots } from './host-bot-store'
import { botClientId } from './host-bots-read'
import * as h from './mobile-cross-host-purposes'
import type { HostTarget } from './paired-server-host-query'

export function useMobileCrossHostMentions(p: {
  open: boolean
  enabled: boolean
  client: RpcClient | null
  hostKey: string | null
  pairedHostId: string | null
  executionHost?: ExecutionHostId
  t: Translate
}): Pick<typeof h.EMPTY_CROSS_HOST, 'bots' | 'slices'> {
  const { open, enabled, client, hostKey, pairedHostId, t } = p
  const [exec, rpcCtx, gates] = [
    p.executionHost ?? LOCAL_EXECUTION_HOST_ID,
    useOptionalRpcClientContext(),
    useOptionalHostProtocolGates()
  ]
  const scopeKey =
    enabled && client && hostKey && pairedHostId
      ? `${pairedHostId}\0${hostKey}\0${botClientId(client)}\0${exec}`
      : ''
  const [published, setPublished] = useState(h.EMPTY_CROSS_HOST)
  const stateRef = useRef<ReturnType<typeof h.emptyScope> | null>(null)
  const readerRef = useRef<symbol | null>(null)
  const refs = useRef({ t, gates })

  useEffect(() => {
    const id = Symbol()
    readerRef.current = id
    h.crossHostReader(id)
    return () => h.crossHostReader(id, null)
  }, [])

  useEffect(() => {
    refs.current = { t, gates }
    if (stateRef.current && stateRef.current.scopeKey !== scopeKey) {
      stateRef.current = null
      setPublished((cur) => (cur === h.EMPTY_CROSS_HOST ? cur : h.EMPTY_CROSS_HOST))
      if (!scopeKey) {
        h.crossHostReader(readerRef.current, new Set())
      }
    }
  }, [t, gates, scopeKey])

  useEffect(() => {
    if (!open || !scopeKey || !client || !hostKey || !pairedHostId) {
      return
    }
    if (stateRef.current?.scopeKey !== scopeKey) {
      stateRef.current = h.emptyScope(scopeKey)
    }
    const st = stateRef.current
    const inter = readViewBase(client).requestRoute?.(undefined)?.intermediary
    const fallback = rpcCtx?.getAllClients().find((e) => e.hostId === pairedHostId)?.client
    const dk = exec === LOCAL_EXECUTION_HOST_ID ? client : (inter ?? fallback ?? null)
    const env = botMentionServer(exec)
    let [alive, seq, inFlight] = [true, 0, 0]
    const [busy, started] = [new Set<string>(), new Set<string>()]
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
      const bots = entries.flatMap((e) => e.mentionBots)
      st.published = { scopeKey, bots, slices: entries.map((e) => e.slice), entries }
      setPublished(st.published)
    }
    const coalescer = createColdBatchCoalescer({ onFlush: publish })
    const dkCaps = () => (dk ? connectionHostStatus(dk)?.status.capabilities : undefined)
    const caps = () => refs.current.gates?.hostCapabilities ?? dkCaps() ?? []
    const feedOf = () =>
      dk && (env !== null || relaysToServers(dk, caps())) ? relayHostsFeed(dk) : null

    const reconcile = (
      sources: readonly HostTarget[],
      feed: RelayHostsFeed | null,
      run: number,
      partial = false
    ) => {
      let imm = false
      const live = () => alive && seq === run
      if (partial) {
        sources.forEach((s) => st.byKey.set(s.hostKey, s))
      } else {
        st.byKey = new Map(sources.map((s) => [s.hostKey, s]))
        for (const k of st.staged.keys()) {
          if (!st.byKey.has(k)) {
            st.staged.delete(k)
            imm = true
          }
        }
      }
      for (const s of sources) {
        const r = h.syncCachedHost(st.staged, s, feed, refs.current.t)
        imm = imm || r.changed
        if (!r.fetch || started.has(r.jobId)) {
          continue
        }
        started.add(r.jobId)
        busy.add(s.hostKey)
        inFlight += 1
        void h
          .fetchAndStageHost(st.staged, s, feed, () => refs.current.t, live)
          .then((o) => {
            if (!live()) {
              return
            }
            busy.delete(s.hostKey)
            inFlight = Math.max(0, inFlight - 1)
            if (o === 'flush') {
              publish()
            }
            if (o === 'staged' || o === 'empty') {
              coalescer.noteArrival(inFlight, o === 'staged' ? 1 : 0)
            } else if (inFlight === 0) {
              coalescer.drain()
            }
          })
      }
      if (imm || (!partial && inFlight === 0)) {
        publish()
      }
    }

    const runTopology = async () => {
      const [run, feed] = [++seq, feedOf()]
      const wanted = () => alive && seq === run
      busy.clear()
      started.clear()
      inFlight = 0
      coalescer.reset()
      const others = (rpcCtx?.getAllClients() ?? [])
        .filter((e) => e.hostId !== pairedHostId)
        .map((e) => ({ ...e, connected: rpcCtx?.getState(e.hostId) === 'connected' }))
      const inst = refs.current.gates?.hostInstallationId ?? null
      const sources = await h.resolveCrossHostTopology(
        [client, dk, hostKey, pairedHostId, env, inst],
        [feed, caps(), others, readerRef.current],
        wanted,
        (tList) => reconcile(tList, feed, run, true)
      )
      if (sources && wanted()) {
        reconcile(sources, feed, run)
      }
    }

    const trigger = () => void (alive && runTopology())
    const f0 = feedOf()
    const unsubs = [
      ...(f0 && dk ? [h.watchRelayFeed(f0, trigger), dk.onStateChange(trigger)] : []),
      ...(rpcCtx
        ? [rpcCtx.subscribeAllHosts(trigger), subscribeHostListLoadRevision(trigger)]
        : []),
      ...(rpcCtx?.getAllClients().map((e) => rpcCtx.subscribeHostState(e.hostId, trigger)) ?? []),
      subscribeHostBots((key) => {
        const s = alive && key && !busy.has(key) ? st.byKey.get(key) : undefined
        if (s && h.syncCachedHost(st.staged, s, feedOf(), refs.current.t).changed) {
          publish()
        }
      })
    ]
    void runTopology()
    return () => {
      ;[alive, seq] = [false, seq + 1]
      coalescer.reset()
      unsubs.forEach((fn) => fn())
    }
  }, [open, scopeKey, client, hostKey, pairedHostId, exec, rpcCtx])

  return published.scopeKey === scopeKey ? published : h.EMPTY_CROSS_HOST
}
