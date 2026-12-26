import { useLayoutEffect, useRef, useState } from 'react'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { useReachableServerClients } from '../../worktree/execution-hosts/use-reachable-server-clients'
import { readListedHostBots, subscribeHostBots } from '../core/host-bot-store'
import { hostBotsKey } from '../core/host-bots-read'
import { readTaskBotsOnce, type TaskBotHost } from './task-bot-hosts'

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
  const { servers } = useReachableServerClients(client, hostCapabilities, active)
  // The list goes while the computer is away; an open picker keeps its servers' bots, as offline.
  const [lastServers, setLastServers] = useState(servers)
  if (servers && servers !== lastServers) {
    setLastServers(servers)
  }
  const [hosts, setHosts] = useState<TaskBotHost[]>([])
  const held = useRef<(() => void)[]>([])
  useLayoutEffect(() => () => held.current.splice(0).forEach((fn) => fn()), [active, client])
  useLayoutEffect(() => {
    if (!active || !client) {
      setHosts([])
      return
    }
    const previous = held.current.splice(0)
    const computers = new Map<string, TaskBotHost & { order: number }>()
    const populated = new Map<string, TaskBotHost & { order: number }>()
    const local = { hostId: 'local', label: hostLabel, relay: 'ready' } as const
    for (const { hostId, label, relay } of [local, ...(lastServers ?? [])]) {
      const hostKey = hostBotsKey(pairedHostId, hostId)
      const desktop = hostId === 'local'
      const rpc = desktop ? client : scopeRpcClientToExecutionHost(client, hostId)
      const online = connected && relay === 'ready'
      const host = { hostId, hostKey, label, online, client: rpc, bots: [], order: computers.size }
      computers.set(hostKey, host)
      if (online && (desktop ? localBots : servers !== null)) {
        void readTaskBotsOnce(host, client, held.current)
      }
    }
    previous.forEach((fn) => fn())
    let revision = 0
    const update = (key?: string) => {
      for (const id of key === undefined ? computers.keys() : [key]) {
        const host = computers.get(id)
        if (!host) {
          return
        }
        const bots = readListedHostBots(id)
        if (bots.length) {
          populated.set(id, { ...host, bots })
        } else if (!populated.delete(id) && key !== undefined) {
          return
        }
      }
      const current = ++revision
      const flush = () => {
        if (revision === current) {
          setHosts([...populated.values()].sort((a, b) => a.order - b.order))
        }
      }
      return key === undefined ? flush() : queueMicrotask(flush)
    }
    update()
    const unsubscribe = subscribeHostBots(update)
    return () => {
      revision++
      unsubscribe()
    }
  }, [active, client, connected, hostLabel, lastServers, pairedHostId, localBots, servers])
  return active && client ? hosts : []
}
