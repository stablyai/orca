import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { PairedServerListItem } from '../../../../../../shared/rpc-contract/paired-server-asks-params'
import { botHostTarget } from '@/lib/bot-hosts'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  requestPairedServerHost,
  usePairedServerHosts
} from '@/components/bots/use-paired-server-client-mentions'
import { PairedServerAgentAccessSwitch } from './PairedServerAgentAccessSwitch'

const NO_SERVERS: readonly PairedServerListItem[] = []

/** The servers a bot host this app is paired to (WSL, a headless server) is paired to in turn, for
 *  its row's switches; empty for a host that runs no bots here or is paired to none. */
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
 *  computer's, so a "Not now" given in a bot's chat on that host can be undone here. */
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
  // What was just set shows at once, against the read it was set over; the next read is the host's
  // answer and replaces it.
  const [set, setSet] = useState<{
    over: readonly PairedServerListItem[]
    values: Map<string, boolean>
  }>()
  const setting = set?.over === servers ? set.values : null
  useEffect(() => {
    requestPairedServerHost(hostId, true)
  }, [hostId])
  const change = (server: PairedServerListItem, allowed: boolean): void => {
    setSet({ over: servers, values: new Map(setting).set(server.environmentId, allowed) })
    void callRuntimeRpc(botHostTarget(hostId), 'pairedServerAsks.setServerAccess', {
      environmentId: server.environmentId,
      allowed
    })
      .catch((error: unknown) => {
        toast.error(error instanceof Error ? error.message : String(error))
        setSet(undefined)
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
          checked={setting?.get(server.environmentId) ?? server.access === 'allowed'}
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
