import { replaceEqualDeep } from '@tanstack/react-query'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { hostConnectionEpoch } from '../../query/host-status-query'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import type { ConnectionPresentationModel as Model } from '../../tasks/screen-state/use-mobile-tasks-connection-presentation'
import {
  relaysToServers,
  scopeRpcClientToExecutionHost
} from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { useRelayHosts } from '../../worktree/execution-hosts/relay-hosts-feed'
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
  const relays = client !== null && relaysToServers(client, hostCapabilities)
  const servers = useRelayHosts(active && relays ? client : null, hostCapabilities)
  const last = useRef(servers)
  const [available, publish] = useState<boolean>()
  const reads = useRef<TaskReads>(new Map())
  const previous = useRef(new Map<string, TaskBotHost>())
  const [state] = useState(() => {
    const empty: {
      keys: readonly string[]
      first: string | null
      sole: Picked
      offered?: boolean
    } = { keys: [], first: null, sole: null }
    return {
      ...empty,
      ready: new Map<string, string | null>(),
      populated: new Set<string>(),
      tree: new Map<number, number>(),
      ranks: new Map<string, number>(),
      open: false,
      update: (_key?: string | null) => {}
    }
  })
  const [heading] = useState(() => ({
    ...createKeyedUpdateListeners(),
    hostMeta: { ...createKeyedUpdateListeners(), get: (k: string) => previous.current.get(k) },
    firstFor: (k: string) => (state.first === null ? null : state.first === k),
    getSoleReady: () => state.sole
  }))
  useLayoutEffect(() => void (servers && (last.current = servers)), [servers])
  const routes = servers ?? last.current
  const { hostByKey, hostKeys } = useMemo(() => {
    const hosts = new Map<string, TaskBotHost>()
    const local = { hostId: 'local', label: hostLabel, relay: 'ready' } as const
    const all = active && client ? [local, ...(routes ?? [])] : []
    for (const { hostId, label, relay } of all) {
      const hostKey = hostBotsKey(pairedHostId, hostId)
      const old = previous.current.get(hostKey)
      const online = connected && relay === 'ready'
      const rpc = hostId === 'local' ? client! : scopeRpcClientToExecutionHost(client!, hostId)
      const same = old?.client === rpc && old.online === online && old.label === label
      hosts.set(hostKey, same ? old : { hostId, hostKey, pairedHostId, label, online, client: rpc })
    }
    return { hostByKey: hosts, hostKeys: replaceEqualDeep(state.keys, [...hosts.keys()]) }
  }, [active, client, routes, hostLabel, pairedHostId, connected, state])
  useLayoutEffect(() => {
    const off = active && client ? subscribeHostBots((key) => state.update(key)) : null
    return () => {
      off?.()
      previous.current = new Map()
      reads.current.forEach((read) => read.release())
    }
  }, [active, client, pairedHostId, state])
  useLayoutEffect(() => {
    const { ready, populated, tree, ranks } = state
    const opening = presentHosts && !state.open
    state.open = presentHosts
    const prev = previous.current
    previous.current = hostByKey
    const stale = new Map(reads.current)
    const sync = (hostKey: string, rank: number, scan = true) => {
      const bots = readListedHostBots(hostKey)
      if (scan) {
        const index = hostByKey.get(hostKey)?.online ? bots.findIndex((b) => !b.paused) : -1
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
        hostKeys.forEach((key, i) => sync(key, i))
      } else if (rank !== undefined) {
        sync(hostKeys[rank], rank)
      }
      if (state.offered !== !!ready.size) {
        publish((state.offered = !!ready.size))
      }
      if (!presentHosts) {
        return
      }
      const old = state.first
      const first = populated.size > 1 ? hostKeys[tree.get(1)!] : null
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
    const reorder = opening || state.keys !== hostKeys
    if (reorder) {
      ready.forEach((_, key) => !hostByKey.has(key) && ready.delete(key))
      heading.hostMeta.notify(state.keys.filter((key) => !hostByKey.has(key)))
      state.keys = hostKeys
      ranks.clear()
      hostKeys.forEach((key, i) => ranks.set(key, i))
      tree.clear()
      populated.clear()
    }
    hostKeys.forEach((hostKey, i) => {
      const host = hostByKey.get(hostKey)!
      const { online, hostId } = host
      const old = prev.get(hostKey)
      if (old !== host) {
        heading.hostMeta.notify([hostKey])
      }
      const scan = opening || old?.online !== online
      if (scan || reorder) {
        sync(hostKey, i, scan)
      }
      if (client && online && (hostId === 'local' ? localBots : servers !== null)) {
        stale.delete(hostKey)
        void readTaskBotsOnce(host, client, reads.current)
      }
    })
    stale.forEach((read) => read.release())
    state.update(null)
  }, [client, epoch, hostByKey, hostKeys, localBots, servers, presentHosts, heading, state])
  return { heading, hostKeys, offered: active && !!client && !!available }
}
type Picked = { hostKey: string; botId: string } | null
