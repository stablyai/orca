import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { hostConnectionEpoch } from '../../query/host-status-query'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import type { ConnectionPresentationModel as Model } from '../../tasks/screen-state/use-mobile-tasks-connection-presentation'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { useReachableServerClients } from '../../worktree/execution-hosts/use-reachable-server-clients'
import { readListedHostBots, subscribeHostBots } from '../core/host-bot-store'
import { hostBotsKey } from '../core/host-bots-read'
import { replaceEqualDeep } from '@tanstack/react-query'
import { readTaskBotsOnce, type TaskBotHost, type TaskReads } from './task-bot-hosts'
import { createKeyedUpdateListeners } from '../../host-screen/identity/updates/keyed-update-listeners'
type Summary = { offered: boolean; showHeadings: boolean; soleReadyKey: string | null }
type Source = Pick<Model, 'desktopClient' | 'hostId' | 'connState' | 'hostCapabilities'>
export function useTaskBotHosts(
  { desktopClient: client, hostId: pairedHostId, connState, hostCapabilities }: Source,
  { hostLabel, active, presentHosts }: { hostLabel: string; active: boolean; presentHosts: boolean }
) {
  const localBots = hostCapabilities.includes(BOTS_MOBILE_RUNTIME_CAPABILITY)
  const connected = connState === 'connected'
  const epoch = client && hostConnectionEpoch(client)
  const { servers } = useReachableServerClients(client, hostCapabilities, active)
  const firstKey = useRef('')
  const [heading] = useState(() => ({
    ...createKeyedUpdateListeners(),
    isFirst: (key: string) => key === firstKey.current
  }))
  const [last, keep] = useState(servers)
  const [pickerSummary, publish] = useState<Summary>()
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
    let populated = 0
    hostSlots.forEach((host, rank) => {
      const { hostKey, online, hostId } = host
      computers.set(hostKey, () => {
        const bots = readListedHostBots(hostKey)
        const index = online ? bots.findIndex((b) => !b.paused) : -1
        const sole = presentHosts && index >= 0 && !bots.some((b, i) => i > index && !b.paused)
        const key = sole ? hostKey + '\n' + bots[index].id : null
        void (index < 0 ? ready.delete(hostKey) : ready.set(hostKey, key))
        let node = 2 ** 32 + rank
        if (presentHosts && !!bots.length !== (first.get(node) === rank)) {
          populated += bots.length ? 1 : -1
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
    let previous: Summary | undefined
    const update = (key?: string) => {
      void (key ? computers.get(key)?.() : computers.forEach((sync) => sync()))
      const nextKey = hostSlots[first.get(1) ?? Infinity]?.hostKey ?? ''
      if (presentHosts && firstKey.current !== nextKey) {
        const old = firstKey.current
        firstKey.current = nextKey
        heading.notify([old, nextKey], true)
      }
      const next = {
        offered: !!ready.size,
        showHeadings: populated > 1,
        soleReadyKey: ready.size === 1 ? (ready.values().next().value ?? null) : null
      }
      if (replaceEqualDeep(previous, next) !== previous) {
        previous = next
        publish((old) => (presentHosts || !old ? next : { ...old, offered: next.offered }))
      }
    }
    update()
    return subscribeHostBots(update)
  }, [active, client, epoch, hostSlots, localBots, servers, presentHosts, heading])
  const offered = active && !!client && !!pickerSummary?.offered
  return { heading, hostSlots, pickerSummary, offered }
}
