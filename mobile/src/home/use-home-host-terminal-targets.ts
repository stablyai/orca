import { useEffect, useMemo, useState } from 'react'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import {
  floatingWorkspaceSupportFromStatus,
  type HostFloatingWorkspaceSupport,
  type HostListRelayServer
} from '../host-list-action-sheet-actions'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  FLOATING_WORKSPACE_WORKTREE_ID,
  getFloatingWorkspaceTitle
} from '../session/floating-workspace'
import { useOpenMobileSession } from '../session/use-open-mobile-session'
import { translate } from '../i18n/mobile-i18n'
import { useKeptByKey } from '../hooks/use-kept-by-key'
import { useHostStatusGates } from '../transport/connection/host-status-gates'
import { decodeHostStatusReply, sendHostStatusRead } from '../query/host-status-query'
import { useRelayHosts } from '../worktree/execution-hosts/relay-hosts-feed'
import {
  relaysToServers,
  scopeRpcClientToExecutionHost
} from '../worktree/execution-hosts/execution-host-scoped-rpc-client'

// The connected host's own status read, keyed apart from relayed `runtime:` ids.
const OWN_HOST = ''
const EMPTY_SUPPORT: ReadonlyMap<string, HostFloatingWorkspaceSupport> = new Map()

/** The machines a Home row's long-press sheet can open a shell on: the host itself and the servers it relays.
 *  `client` is the connected host's client, null while it is offline. */
export function useHomeHostTerminalTargets(args: {
  hostId: string | undefined
  client: RpcClient | null
}): {
  floatingWorkspace: HostFloatingWorkspaceSupport
  relayServers: HostListRelayServer[]
  onOpenTerminal: (hostId: string, executionHost?: ExecutionHostId) => void
} {
  const { hostId, client } = args
  const openMobileSession = useOpenMobileSession()
  const connState = client ? 'connected' : 'disconnected'
  const gates = useHostStatusGates({ hostId, client, connState })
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
  const readIds: (typeof OWN_HOST | ExecutionHostId)[] = [
    OWN_HOST,
    ...servers.filter((server) => server.relay === 'ready').map((server) => server.hostId)
  ]
  // Re-read only when the ready set changes, not on each feed refresh.
  const reads = useKeptByKey(readIds.join('\n'), readIds)
  // Held with the client it was read on, so another host's answers never show.
  const [answers, setAnswers] = useState<{
    client: RpcClient | null
    support: ReadonlyMap<string, HostFloatingWorkspaceSupport>
  }>({ client: null, support: new Map() })
  const support = answers.client === client ? answers.support : EMPTY_SUPPORT
  useEffect(() => {
    if (!client) {
      return
    }
    let live = true
    // status.get is execution-host routed, so each relayed server answers for itself.
    for (const id of reads) {
      const target = id === OWN_HOST ? client : scopeRpcClientToExecutionHost(client, id)
      void sendHostStatusRead(target)
        .then((reply) => floatingWorkspaceSupportFromStatus(decodeHostStatusReply(reply)?.status))
        .catch((): HostFloatingWorkspaceSupport => 'unsupported')
        .then((answer) => {
          if (live) {
            setAnswers((current) => ({
              client,
              support: new Map(current.client === client ? current.support : EMPTY_SUPPORT).set(
                id,
                answer
              )
            }))
          }
        })
    }
    return () => {
      live = false
    }
  }, [client, reads])
  const relayServers = servers.map(
    (server) =>
      ({
        hostId: server.hostId,
        label: server.label,
        relay: server.relay,
        floatingWorkspace: support.get(server.hostId) ?? 'pending'
      }) satisfies HostListRelayServer
  )
  return {
    floatingWorkspace: support.get(OWN_HOST) ?? 'pending',
    relayServers,
    // Standalone: Home spans machines, so Back from the shell returns to Home, not this host's list.
    onOpenTerminal: (target, executionHost) =>
      openMobileSession({
        hostId: target,
        worktreeId: FLOATING_WORKSPACE_WORKTREE_ID,
        name: getFloatingWorkspaceTitle(translate),
        ...(executionHost ? { executionHost } : {}),
        standalone: true,
        newTerminal: true
      })
  }
}
