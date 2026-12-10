import { useEffect, useMemo, useState } from 'react'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import type {
  HostFloatingWorkspaceSupport,
  HostListRelayServer
} from '../host-list-action-sheet-actions'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { floatingWorkspaceSessionPath } from '../session/floating-workspace'
import { useKeptByKey } from '../hooks/use-kept-by-key'
import { useHostStatusGates } from '../transport/connection/host-status-gates'
import { decodeHostStatusReply, sendHostStatusRead } from '../query/host-status-query'
import { useRelayHosts } from '../worktree/execution-hosts/relay-hosts-feed'
import {
  relaysToServers,
  scopeRpcClientToExecutionHost
} from '../worktree/execution-hosts/execution-host-scoped-rpc-client'

/** The machines a Home row's long-press sheet can open a shell on: the host itself and the servers it relays.
 *  `client` is the connected host's client, null while it is offline. */
export function useHomeHostTerminalTargets(args: {
  hostId: string | undefined
  client: RpcClient | null
  router: { push: (href: string) => void }
}): {
  floatingWorkspace: HostFloatingWorkspaceSupport
  relayServers: HostListRelayServer[]
  onOpenTerminal: (hostId: string, executionHost?: ExecutionHostId) => void
} {
  const { hostId, client, router } = args
  const connState = client ? 'connected' : 'disconnected'
  const gates = useHostStatusGates({ hostId, client, connState })
  const floatingWorkspace: HostFloatingWorkspaceSupport =
    gates.statusPending || !gates.statusReadable
      ? gates.statusPending
        ? 'pending'
        : 'unsupported'
      : gates.floatingWorkspaceEnabled
        ? 'supported'
        : 'unsupported'
  const relays = client !== null && relaysToServers(client, gates.hostCapabilities)
  const listed = useRelayHosts(relays ? client : null, gates.hostCapabilities)
  // Stopped or unreachable servers are left out; an outdated one shows why it cannot open a shell.
  const servers = useMemo(
    () =>
      (listed ?? []).filter(
        (server): server is typeof server & { relay: 'ready' | 'update-needed' } =>
          server.relay !== 'unavailable' &&
          server.stoppedOnDesktop !== true &&
          server.unavailableOnDesktop !== true
      ),
    [listed]
  )
  const readyIds = servers
    .filter((server) => server.relay === 'ready')
    .map((server) => server.hostId)
  // Re-read only when the ready set changes, not on each feed refresh.
  const readyServers = useKeptByKey(readyIds.join('\n'), readyIds)
  const [support, setSupport] = useState<ReadonlyMap<string, boolean>>(new Map())
  useEffect(() => {
    if (!client || readyServers.length === 0) {
      return
    }
    let live = true
    // status.get is execution-host routed, so each server answers for its own floating terminal setting.
    for (const serverId of readyServers) {
      void sendHostStatusRead(scopeRpcClientToExecutionHost(client, serverId))
        .then((reply) => decodeHostStatusReply(reply)?.status?.floatingWorkspaceEnabled === true)
        .catch(() => false)
        .then((enabled) => {
          if (live) {
            setSupport((current) => new Map(current).set(serverId, enabled))
          }
        })
    }
    return () => {
      live = false
    }
  }, [client, readyServers])
  const relayServers = servers.map((server) => {
    const enabled = support.get(server.hostId)
    return {
      hostId: server.hostId,
      label: server.label,
      relay: server.relay,
      floatingWorkspace: enabled === undefined ? 'pending' : enabled ? 'supported' : 'unsupported'
    } satisfies HostListRelayServer
  })
  return {
    floatingWorkspace,
    relayServers,
    onOpenTerminal: (target, executionHost) =>
      router.push(floatingWorkspaceSessionPath(target, { newTerminal: true, executionHost }))
  }
}
