import { useEffect } from 'react'
import { toast } from 'sonner'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { PairedServerListItem } from '../../../../../shared/rpc-contract/paired-server-asks-params'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import {
  requestPairedServerHost,
  showPairedServerAccess,
  usePairedServerHosts
} from '@/components/bots/use-paired-server-client-mentions'
import { setPairedServerAgentAccess } from './use-paired-server-agent-access'
import { PairedServerAgentAccessSection } from './PairedServerAgentAccessSwitch'

const NO_SERVERS: readonly PairedServerListItem[] = []

/** "Messages from other computers" for a bot host this app is paired to (WSL, a headless server):
 *  the servers it is paired to in turn, each switch set on that host. The same switch as this
 *  computer's, so a "Not now" given in an agent's chat on that host can be undone here. */
export function PairedHostServerAccessSwitches({
  hostId
}: {
  hostId: ExecutionHostId
}): React.JSX.Element | null {
  const servers = usePairedServerHosts(true).get(hostId)?.servers ?? NO_SERVERS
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
  return <PairedServerAgentAccessSection servers={servers} onChange={change} />
}
