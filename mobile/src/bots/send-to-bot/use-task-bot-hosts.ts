import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { hostConnectionEpoch } from '../../query/host-status-query'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import type { ConnectionPresentationModel as Model } from '../../tasks/screen-state/use-mobile-tasks-connection-presentation'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { useReachableServerClients } from '../../worktree/execution-hosts/use-reachable-server-clients'
import { readListedHostBots, subscribeHostBots } from '../core/host-bot-store'
import { hostBotsKey } from '../core/host-bots-read'
import { readTaskBotsOnce, type TaskBotHost, type TaskReads } from './task-bot-hosts'
import { createKeyedUpdateListeners } from '../../host-screen/identity/updates/keyed-update-listeners'
type Source = Pick<Model, 'desktopClient' | 'hostId' | 'connState' | 'hostCapabilities'>
export function useTaskBotHosts(
  { desktopClient: client, hostId: pairedHostId, connState, hostCapabilities }: Source,
  { hostLabel, active, presentHosts }: { hostLabel: string; active: boolean; presentHosts: boolean }
) {
  const localBots = hostCapabilities.includes(BOTS_MOBILE_RUNTIME_CAPABILITY)
  const connected = connState === 'connected'
  const epoch = client && hostConnectionEpoch(client)
  const { servers } = useReachableServerClients(client, hostCapabilities, active)
  const last = useRef(servers)
  const [available, publish] = useState<boolean>()
  const reads = useRef<TaskReads>(new Map())
  const previous = useRef(new Map<string, TaskBotHost>())
  const [indexes] = useState(() => ({
    ready: new Map<string, string | null>(),
    populated: new Set<string>(),
    tree: new Map<number, number>(),
    ranks: new Map<string, number>()
  }))
  const summary = useRef({
    open: false,
    first: null as string | null,
    sole: null as Picked,
    offered: undefined as boolean | undefined,
    update: (_key?: string | null) => {}
  })
  const [heading] = useState(() => ({
    ...createKeyedUpdateListeners(),
    firstFor: (k: string) => (summary.current.first === null ? null : summary.current.first === k),
    getSoleReady: () => summary.current.sole
  }))
  useLayoutEffect(() => void (servers && (last.current = servers)), [servers])
  const routes = servers ?? last.current
  const hostByKey = useMemo(() => {
    const hosts = new Map<string, TaskBotHost>()
    const local = { hostId: 'local', label: hostLabel, relay: 'ready' } as const
    if (!active || !client) {
      return hosts
    }
    for (const { hostId, label, relay } of [local, ...(routes ?? [])]) {
      const hostKey = hostBotsKey(pairedHostId, hostId)
      const old = previous.current.get(hostKey)
      const online = connected && relay === 'ready'
      const rpc = hostId === 'local' ? client : scopeRpcClientToExecutionHost(client, hostId)
      const same = old?.client === rpc && old.online === online && old.label === label
      hosts.set(hostKey, same ? old : { hostId, hostKey, pairedHostId, label, online, client: rpc })
    }
    return hosts
  }, [active, client, routes, hostLabel, pairedHostId, connected])
  const hostSlots = useMemo(() => Array.from(hostByKey.values()), [hostByKey])
  useLayoutEffect(() => {
    const off = active && client ? subscribeHostBots((key) => summary.current.update(key)) : null
    return () => {
      off?.()
      reads.current.forEach((read) => read.release())
    }
  }, [active, client, pairedHostId])
  useLayoutEffect(() => {
    const state = summary.current
    const { ready, populated, tree, ranks } = indexes
    const opening = presentHosts && !state.open
    state.open = presentHosts
    const prev = previous.current
    previous.current = hostByKey
    const stale = new Map(reads.current)
    const sync = ({ hostKey, online }: TaskBotHost, rank: number, scan = true) => {
      const bots = readListedHostBots(hostKey)
      if (scan) {
        const index = online ? bots.findIndex((b) => !b.paused) : -1
        const single = presentHosts && index >= 0 && !bots.some((b, i) => i > index && !b.paused)
        const id = single ? bots[index].id : null
        void (index < 0 ? ready.delete(hostKey) : ready.set(hostKey, id))
      }
      if (!presentHosts) {
        return
      }
      void (bots.length ? populated.add(hostKey) : populated.delete(hostKey))
      // Each parent holds the first populated rank in its subtree.
      let node = 2 ** 32 + rank
      let value = bots.length ? rank : Infinity
      while (node && tree.get(node) !== value) {
        tree.set(node, value)
        node = Math.floor(node / 2)
        value = Math.min(tree.get(2 * node) ?? Infinity, tree.get(2 * node + 1) ?? Infinity)
      }
    }
    state.update = (key?: string | null) => {
      const rank = key ? ranks.get(key) : undefined
      if (key === undefined) {
        hostSlots.forEach((host, i) => sync(host, i))
      } else if (rank !== undefined) {
        sync(hostSlots[rank], rank)
      }
      if (state.offered !== !!ready.size) {
        publish((state.offered = !!ready.size))
      }
      if (!presentHosts) {
        return
      }
      const old = state.first
      const first = populated.size > 1 ? hostSlots[tree.get(1)!].hostKey : null
      const single = ready.size === 1 ? ready.entries().next().value : null
      const auto = single?.[1] ? { hostKey: single[0], botId: single[1] } : null
      if (old !== first) {
        state.first = first
        const keys = old && first ? [old, first] : [...populated]
        heading.notify(key && !first ? [key, ...keys] : keys, true)
      }
      if (state.sole?.hostKey !== auto?.hostKey || state.sole?.botId !== auto?.botId) {
        state.sole = auto
        heading.notify([])
      }
    }
    const moved = hostSlots.some((h, i) => ranks.get(h.hostKey) !== i)
    const reorder = opening || moved || prev.size !== hostSlots.length
    if (reorder) {
      ready.forEach((_, key) => !hostByKey.has(key) && ready.delete(key))
      ranks.clear()
      hostSlots.forEach((h, i) => ranks.set(h.hostKey, i))
      tree.clear()
      populated.clear()
    }
    hostSlots.forEach((host, i) => {
      const { hostKey, online, hostId } = host
      const scan = opening || prev.get(hostKey)?.online !== online
      if (scan || reorder) {
        sync(host, i, scan)
      }
      if (client && online && (hostId === 'local' ? localBots : servers !== null)) {
        stale.delete(hostKey)
        void readTaskBotsOnce(host, client, reads.current)
      }
    })
    stale.forEach((read) => read.release())
    state.update(null)
  }, [client, epoch, hostByKey, hostSlots, localBots, servers, presentHosts, heading, indexes])
  return { heading, hostSlots, hostByKey, offered: active && !!client && !!available }
}
type Picked = { hostKey: string; botId: string } | null
