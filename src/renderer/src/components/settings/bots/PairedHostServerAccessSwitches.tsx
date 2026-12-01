import { useEffect, useState } from 'react'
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

type Access = PairedServerListItem['access']

/** Per host and server: the writes in order, and the choice the last one makes while any is on its
 *  way, so a read that lands mid-write never shows an older choice. */
const writes = new Map<string, { queue: Promise<unknown>; access: Access }>()

const writeKey = (hostId: ExecutionHostId, environmentId: string): string =>
  `${hostId}\n${environmentId}`

/** "Messages from other computers" for a bot host this app is paired to (WSL, a headless server):
 *  the servers it is paired to in turn, each switch set on that host. The same switch as this
 *  computer's, so a "Not now" given in an agent's chat on that host can be undone here. */
export function PairedHostServerAccessSwitches({
  hostId
}: {
  hostId: ExecutionHostId
}): React.JSX.Element | null {
  const read = usePairedServerHosts(true).get(hostId)?.servers ?? NO_SERVERS
  // Re-renders when a write settles, so its pending choice stops covering the read.
  const [, setSettled] = useState(0)
  // Read fresh on open, not a read up to a minute old; then on that host's change notices, the
  // same notice the sidebar follows.
  useEffect(() => {
    requestPairedServerHost(hostId, true)
    return onBotsChanged(() => requestPairedServerHost(hostId, true), hostId, { kinds: ['chats'] })
  }, [hostId])
  const servers = read.map((server) => {
    const pending = writes.get(writeKey(hostId, server.environmentId))
    return pending ? { ...server, access: pending.access } : server
  })
  const change = (server: PairedServerListItem, allowed: boolean): void => {
    const key = writeKey(hostId, server.environmentId)
    const before = writes.get(key)
    const access: Access = allowed ? 'allowed' : 'dismissed'
    const entry = {
      access,
      queue: (before?.queue ?? Promise.resolve())
        .then(() => setPairedServerAgentAccess(server.environmentId, allowed, hostId))
        .catch((error: unknown) => {
          // Refused (the server is no longer paired there, say): the fresh read below shows it.
          toast.error(error instanceof Error ? error.message : String(error))
        })
        .finally(() => {
          // Only the last write lets go, then reads what the host kept.
          if (writes.get(key) === entry) {
            writes.delete(key)
            requestPairedServerHost(hostId, true)
            setSettled((count) => count + 1)
          }
        })
    }
    writes.set(key, entry)
    showPairedServerAccess(hostId, server.environmentId, access)
  }
  return <PairedServerAgentAccessSection servers={servers} onChange={change} />
}
