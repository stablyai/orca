import { useEffect, useSyncExternalStore } from 'react'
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
import {
  pendingHostSwitchAccess,
  readPendingHostSwitches,
  subscribeHostSwitchWrites,
  writeHostSwitch
} from './paired-host-switch-writes'

const NO_SERVERS: readonly PairedServerListItem[] = []

/** "Messages from other computers" for a bot host this app is paired to (WSL, a headless server):
 *  the servers it is paired to in turn, each switch set on that host. The same switch as this
 *  computer's, so a "Not now" given in an agent's chat on that host can be undone here. */
export function PairedHostServerAccessSwitches({
  hostId
}: {
  hostId: ExecutionHostId
}): React.JSX.Element | null {
  const read = usePairedServerHosts(true).get(hostId)?.servers ?? NO_SERVERS
  // Choices still on their way, in whichever window shows these switches.
  const pending = useSyncExternalStore(
    subscribeHostSwitchWrites,
    readPendingHostSwitches,
    readPendingHostSwitches
  )
  // Read fresh on open, not a read up to a minute old; then on that host's change notices, the
  // same notice the sidebar follows.
  useEffect(() => {
    requestPairedServerHost(hostId, true)
    return onBotsChanged(() => requestPairedServerHost(hostId, true), hostId, { kinds: ['chats'] })
  }, [hostId])
  const servers = read.map((server) => {
    const access = pendingHostSwitchAccess(hostId, server.environmentId, pending)
    return access === undefined ? server : { ...server, access }
  })
  const change = (server: PairedServerListItem, allowed: boolean): void => {
    void writeHostSwitch(hostId, server.environmentId, allowed, {
      write: () => setPairedServerAgentAccess(server.environmentId, allowed, hostId),
      saved: (access) => showPairedServerAccess(hostId, server.environmentId, access),
      failed: (error) => toast.error(error instanceof Error ? error.message : String(error)),
      settled: () => requestPairedServerHost(hostId, true)
    })
  }
  return <PairedServerAgentAccessSection servers={servers} onChange={change} />
}
