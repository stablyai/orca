import { useLayoutEffect, useState } from 'react'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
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
  const connected = connState === 'connected'
  const { servers, serverClients } = useReachableServerClients(client, hostCapabilities, active)
  // The list goes while the computer is away; an open picker keeps its servers' bots, as offline.
  const [lastServers, setLastServers] = useState(servers)
  if (servers && servers !== lastServers) {
    setLastServers(servers)
  }
  const [hosts, setHosts] = useState<TaskBotHost[]>([])
  const servesBots = hostCapabilities.includes(BOTS_MOBILE_RUNTIME_CAPABILITY)

  useLayoutEffect(() => {
    if (!active || !connected || !client) {
      return
    }
    const releases: (() => void)[] = []
    const read = (server: RpcClient, hostId: TaskBotHost['hostId']) => {
      const hostKey = hostBotsKey(pairedHostId, hostId)
      void readTaskBotsOnce({ hostId, hostKey, client: server }, client, releases)
    }
    if (servesBots) {
      read(client, LOCAL_EXECUTION_HOST_ID)
    }
    serverClients.forEach(read)
    return () => releases.forEach((release) => release())
  }, [active, connected, client, pairedHostId, servesBots, serverClients])

  useLayoutEffect(() => {
    if (!active || !client) {
      setHosts([])
      return
    }
    const computers = new Map<string, TaskBotHost>()
    const local = { hostId: LOCAL_EXECUTION_HOST_ID, label: hostLabel, relay: 'ready' } as const
    for (const { hostId, label, relay } of [local, ...(lastServers ?? [])]) {
      const hostKey = hostBotsKey(pairedHostId, hostId)
      const server =
        hostId === LOCAL_EXECUTION_HOST_ID ? client : scopeRpcClientToExecutionHost(client, hostId)
      const online = connected && relay === 'ready'
      computers.set(hostKey, { hostId, hostKey, label, online, client: server, bots: [] })
    }
    const update = (key?: string) => {
      for (const id of key === undefined ? computers.keys() : [key]) {
        const host = computers.get(id)
        if (!host) {
          return
        }
        const bots = readListedHostBots(id)
        if (key !== undefined && !bots.length && !host.bots.length) {
          return
        }
        computers.set(id, { ...host, bots })
      }
      setHosts([...computers.values()].filter((host) => host.bots.length))
    }
    update()
    return subscribeHostBots(update)
  }, [active, client, connected, hostLabel, lastServers, pairedHostId])
  return active && client ? hosts : []
}
