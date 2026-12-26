import { useEffect, useMemo, useState } from 'react'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { useReachableServerClients } from '../../worktree/execution-hosts/use-reachable-server-clients'
import { useAllListedHostBots } from '../core/host-bot-store'
import { hostBotsKey } from '../core/host-bots-read'
import { readTaskBotsOnce, type TaskBotHost } from './task-bot-hosts'

/** Every computer with bots, for a task open now: this one first, then its servers. */
export function useTaskBotHosts(args: {
  client: RpcClient | null
  pairedHostId: string
  connState: ConnectionState
  hostCapabilities: readonly string[]
  hostLabel: string
  /** A task is open; nothing is read before one is. */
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
  const listed = useAllListedHostBots(active)
  const servesBots = hostCapabilities.includes(BOTS_MOBILE_RUNTIME_CAPABILITY)

  useEffect(() => {
    if (!active || !connected || !client) {
      return
    }
    if (servesBots) {
      const hostKey = hostBotsKey(pairedHostId)
      void readTaskBotsOnce({ hostId: LOCAL_EXECUTION_HOST_ID, hostKey, client }, client)
    }
    for (const [hostId, server] of serverClients) {
      const hostKey = hostBotsKey(pairedHostId, hostId)
      void readTaskBotsOnce({ hostId, hostKey, client: server }, client)
    }
  }, [active, connected, client, pairedHostId, servesBots, serverClients])

  return useMemo(() => {
    if (!client) {
      return []
    }
    const computers: Omit<TaskBotHost, 'hostKey' | 'bots'>[] = [
      { hostId: LOCAL_EXECUTION_HOST_ID, label: hostLabel, client, online: connected },
      ...(lastServers ?? []).map((server) => ({
        hostId: server.hostId,
        label: server.label,
        client: scopeRpcClientToExecutionHost(client, server.hostId),
        online: connected && server.relay === 'ready'
      }))
    ]
    return computers.flatMap((computer): TaskBotHost[] => {
      const hostKey = hostBotsKey(pairedHostId, computer.hostId)
      const bots = listed.get(hostKey) ?? []
      return bots.length > 0 ? [{ ...computer, hostKey, bots }] : []
    })
  }, [client, connected, hostLabel, lastServers, listed, pairedHostId])
}
