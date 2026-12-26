import { useLayoutEffect, useRef, useState } from 'react'
import { hostConnectionEpoch } from '../../query/host-status-query'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { useReachableServerClients } from '../../worktree/execution-hosts/use-reachable-server-clients'
import { readListedHostBots, subscribeHostBots } from '../core/host-bot-store'
import { hostBotsKey } from '../core/host-bots-read'
import { readTaskBotsOnce, type TaskBotHost, type TaskReads } from './task-bot-hosts'
const identity = ['id', 'name', 'paused', 'folderWorkspaceId', 'chatSessionId', 'hostId', 'role']
const fields = [...identity, 'avatar', 'avatarColor', 'avatarOutfit', 'createdAt', 'sidebarOrder']
export function useTaskBotHosts(args: {
  client: RpcClient | null
  pairedHostId: string
  connState: ConnectionState
  hostCapabilities: readonly string[]
  hostLabel: string
  active: boolean
}): readonly TaskBotHost[] {
  const { client, pairedHostId, connState, hostCapabilities, hostLabel, active } = args
  const localBots = hostCapabilities.includes(BOTS_MOBILE_RUNTIME_CAPABILITY)
  const connected = connState === 'connected'
  const epoch = client && hostConnectionEpoch(client)
  const { servers } = useReachableServerClients(client, hostCapabilities, active)
  const last = useRef(servers)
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
    let changed = true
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
  }, [active, client, connected, epoch, hostLabel, pairedHostId, localBots, servers])
  return active && client ? hosts : []
}
