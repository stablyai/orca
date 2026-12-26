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
  const firstKey = useRef<string | null>(null)
  const sole = useRef<string | null>(null)
  const [heading] = useState(() => ({
    ...createKeyedUpdateListeners(),
    firstFor: (key: string) => (firstKey.current === null ? null : firstKey.current === key),
    getSoleReady: () => sole.current
  }))
  const [last, keep] = useState(servers)
  const [available, publish] = useState<boolean>()
  const reads = useRef<TaskReads>(new Map())
  useLayoutEffect(() => void (servers && keep(servers)), [servers])
  const routes = servers ?? last
  const hostSlots = useMemo(() => {
    const local = { hostId: 'local', label: hostLabel, relay: 'ready' } as const
    return !active || !client
      ? []
      : [local, ...(routes ?? [])].map(({ hostId, label, relay }): TaskBotHost => ({
          hostId,
          label,
          pairedHostId,
          hostKey: hostBotsKey(pairedHostId, hostId),
          online: connected && relay === 'ready',
          client: hostId === 'local' ? client : scopeRpcClientToExecutionHost(client, hostId)
        }))
  }, [active, client, routes, hostLabel, pairedHostId, connected])
  useLayoutEffect(() => () => reads.current.forEach((read) => read.release()), [active, client])
  useLayoutEffect(() => {
    if (!active || !client) {
      return publish(undefined)
    }
    const stale = new Map(reads.current)
    const computers = new Map<string, () => void>()
    const ready = new Map<string, string | null>()
    // Fixed 32-bit ranks. Each parent stores the first populated rank in its subtree.
    const first = new Map<number, number>()
    const populated = new Set<string>()
    hostSlots.forEach((host, rank) => {
      const { hostKey, online, hostId } = host
      computers.set(hostKey, () => {
        const bots = readListedHostBots(hostKey)
        const index = online ? bots.findIndex((b) => !b.paused) : -1
        const single = presentHosts && index >= 0 && !bots.some((b, i) => i > index && !b.paused)
        const key = single ? hostKey + '\n' + bots[index].id : null
        void (index < 0 ? ready.delete(hostKey) : ready.set(hostKey, key))
        let node = 2 ** 32 + rank
        if (presentHosts && !!bots.length !== (first.get(node) === rank)) {
          void (bots.length ? populated.add(hostKey) : populated.delete(hostKey))
          let value = bots.length ? rank : Infinity
          while (node && first.get(node) !== value) {
            first.set(node, value)
            node = Math.floor(node / 2)
            const left = first.get(2 * node) ?? Infinity
            value = Math.min(left, first.get(2 * node + 1) ?? Infinity)
          }
        }
      })
      if (online && (hostId === 'local' ? localBots : servers !== null)) {
        stale.delete(hostKey)
        void readTaskBotsOnce(host, client, reads.current)
      }
    })
    stale.forEach((read) => read.release())
    let previous: boolean | undefined
    const update = (key?: string) => {
      void (key ? computers.get(key)?.() : computers.forEach((sync) => sync()))
      if (previous !== !!ready.size) {
        publish((previous = !!ready.size))
      }
      if (presentHosts) {
        const old = firstKey.current
        const next = populated.size > 1 ? hostSlots[first.get(1)!].hostKey : null
        const auto = ready.size === 1 ? (ready.values().next().value ?? null) : null
        if (old !== next) {
          firstKey.current = next
          const keys = old && next ? [old, next] : [...populated]
          heading.notify(key && !next ? [key, ...keys] : keys, true)
        }
        if (sole.current !== auto) {
          sole.current = auto
          heading.notify([])
        }
      }
    }
    update()
    return subscribeHostBots(update)
  }, [active, client, epoch, hostSlots, localBots, servers, presentHosts, heading])
  return { heading, hostSlots, offered: active && !!client && !!available }
}
