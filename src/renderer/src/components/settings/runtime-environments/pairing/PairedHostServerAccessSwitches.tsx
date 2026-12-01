import { useEffect } from 'react'
import { toast } from 'sonner'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { PairedServerListItem } from '../../../../../../shared/rpc-contract/paired-server-asks-params'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import {
  requestPairedServerHost,
  showPairedServerAccess,
  usePairedServerHosts
} from '@/components/bots/use-paired-server-client-mentions'
import { setPairedServerAgentAccess } from './use-paired-server-agent-access'
import { PairedServerAgentAccessSwitch } from './PairedServerAgentAccessSwitch'

const NO_SERVERS: readonly PairedServerListItem[] = []

/** The servers an agent host this app is paired to (WSL, a headless server) is paired to in turn,
 *  for its row's switches; empty for a host that runs no agents here or is paired to none. */
export function usePairedHostServers(environmentId: string): readonly PairedServerListItem[] {
  return pairedHostServers(usePairedServerHosts(true), environmentId)
}

/** usePairedHostServers for a list of rows: one read shared by every row. */
export function usePairedHostServerLists(): (
  environmentId: string
) => readonly PairedServerListItem[] {
  const reads = usePairedServerHosts(true)
  return (environmentId) => pairedHostServers(reads, environmentId)
}

function pairedHostServers(
  reads: ReturnType<typeof usePairedServerHosts>,
  environmentId: string
): readonly PairedServerListItem[] {
  return reads.get(toRuntimeExecutionHostId(environmentId))?.servers ?? NO_SERVERS
}

/** One switch per server the host is paired to, set on that host: the same switch as this
 *  computer's, so a "Not now" given in an agent's chat on that host can be undone here. */
export function PairedHostServerAccessSwitches({
  environmentId,
  hostName,
  servers
}: {
  environmentId: string
  hostName: string
  servers: readonly PairedServerListItem[]
}): React.JSX.Element {
  const hostId: ExecutionHostId = toRuntimeExecutionHostId(environmentId)
  // A prompt answered on that host changes its switch; the same notice the sidebar follows.
  useEffect(
    () => onBotsChanged(() => requestPairedServerHost(hostId, true), hostId, { kinds: ['chats'] }),
    [hostId]
  )
  const change = (server: PairedServerListItem, allowed: boolean): void => {
    showPairedServerAccess(hostId, server.environmentId, allowed ? 'allowed' : 'dismissed')
    setPairedServerAgentAccess(server.environmentId, allowed, hostId)
      .catch((error: unknown) => {
        // Refused (the server is no longer paired there, say): only this switch goes back.
        showPairedServerAccess(hostId, server.environmentId, server.access)
        toast.error(error instanceof Error ? error.message : String(error))
      })
      .finally(() => requestPairedServerHost(hostId, true))
  }
  return (
    <>
      {servers.map((server) => (
        <PairedServerAgentAccessSwitch
          key={server.environmentId}
          variant="settings"
          serverName={server.serverName}
          targetHost={hostName}
          checked={server.access === 'allowed'}
          unsupported={server.supported === false}
          onCheckedChange={(allowed) => change(server, allowed)}
        />
      ))}
    </>
  )
}

/** A host row's footer with its server switches above what it already shows. */
export function withPairedHostServerSwitches(
  host: { id: string; name: string },
  serversOf: (environmentId: string) => readonly PairedServerListItem[],
  footer: React.ReactNode
): React.ReactNode {
  const servers = serversOf(host.id)
  return servers.length === 0 ? (
    footer
  ) : (
    <>
      <PairedHostServerAccessSwitches
        environmentId={host.id}
        hostName={host.name}
        servers={servers}
      />
      {footer}
    </>
  )
}
