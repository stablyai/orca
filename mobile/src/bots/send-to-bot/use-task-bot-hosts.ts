import { useLayoutEffect, useRef, useState } from 'react'
import { hostConnectionEpoch } from '../../query/host-status-query'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import type { ConnectionPresentationModel as Model } from '../../tasks/screen-state/use-mobile-tasks-connection-presentation'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { useReachableServerClients } from '../../worktree/execution-hosts/use-reachable-server-clients'
import { readListedHostBots, subscribeHostBots } from '../core/host-bot-store'
import { hostBotsKey } from '../core/host-bots-read'
import type { TaskBotHost } from './task-bot-hosts'
import { anyBotCanTakeTask, readTaskBotsOnce, type TaskReads } from './task-bot-hosts'
const identity = ['id', 'name', 'paused', 'folderWorkspaceId', 'chatSessionId', 'hostId', 'role']
const fields = [...identity, 'avatar', 'avatarColor', 'avatarOutfit', 'createdAt', 'sidebarOrder']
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
  const [offered, setOffered] = useState(false)
  const available = useRef(false)
  const [hosts, setHosts] = useState<TaskBotHost[]>([])
  const reads = useRef<TaskReads>(new Map())
  useLayoutEffect(() => () => reads.current.forEach((read) => read.release()), [active, client])
  useLayoutEffect(() => {
    if (!active || !client) {
      return setHosts([])
    }
    last.current = servers ?? last.current
    const stale = new Map(reads.current)
    const computers = new Map<string, () => void>()
    const ready = new Set<string>()
    let changed = presentHosts
    const rows = new Map<string, TaskBotHost & { order: number }>()
    const local = { hostId: 'local', label: hostLabel, relay: 'ready' } as const
    for (const { hostId, label, relay } of [local, ...(last.current ?? [])]) {
      const hostKey = hostBotsKey(pairedHostId, hostId)
      const desktop = hostId === 'local'
      const rpc = desktop ? client : scopeRpcClientToExecutionHost(client, hostId)
      const online = connected && relay === 'ready'
      const host = { hostId, hostKey, label, online, client: rpc, order: computers.size }
      computers.set(hostKey, () => {
        const bots = readListedHostBots(hostKey)
        void (anyBotCanTakeTask([{ online, bots }]) ? ready.add(hostKey) : ready.delete(hostKey))
        if (!presentHosts) {
          return
        }
        const old = rows.get(hostKey)?.bots ?? []
        const matches = () => bots.every((b, i) => fields.every((k) => b[k] === old[i][k]))
        if (old !== bots && (old.length !== bots.length || !matches())) {
          changed = true
          void (bots.length ? rows.set(hostKey, { ...host, bots }) : rows.delete(hostKey))
        }
      })
      if (online && (desktop ? localBots : servers !== null)) {
        stale.delete(hostKey)
        void readTaskBotsOnce(host, client, reads.current)
      }
    }
    stale.forEach((read) => read.release())
    let rev = 0
    const update = (key?: string) => {
      void (key ? computers.get(key)?.() : computers.forEach((sync) => sync()))
      const nextReady = ready.size > 0
      if (available.current !== nextReady) {
        available.current = nextReady
        setOffered(nextReady)
      }
      if (changed) {
        changed = false
        const next = ++rev
        const flush = () =>
          next === rev && setHosts([...rows.values()].sort((a, b) => a.order - b.order))
        return key ? queueMicrotask(flush) : flush()
      }
    }
    update()
    const unsubscribe = subscribeHostBots(update)
    return () => void (rev++, unsubscribe())
  }, [active, client, connected, epoch, hostLabel, pairedHostId, localBots, servers, presentHosts])
  return { hosts, offered: active && !!client && offered }
}
