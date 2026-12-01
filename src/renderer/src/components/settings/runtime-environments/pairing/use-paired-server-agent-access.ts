import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { ownBotHost } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import {
  PairedServerServersResult,
  type PairedServerListItem
} from '../../../../../../shared/rpc-contract/paired-server-asks-params'

const NO_SERVERS: ReadonlyMap<string, PairedServerListItem> = new Map()

/** Lets a paired server's agents message agents on this computer, or stops them. */
export async function setPairedServerAgentAccess(
  environmentId: string,
  allowed: boolean
): Promise<void> {
  await callRuntimeRpc(ownBotHost().target, 'pairedServerAsks.setServerAccess', {
    environmentId,
    allowed
  })
}

/** A pairing dialog's switch, once the server is saved: never turns an existing server off. */
export function allowPairedServerAgentsAfterPairing(environmentId: string): void {
  setPairedServerAgentAccess(environmentId, true).catch((error: unknown) =>
    toast.error(error instanceof Error ? error.message : String(error))
  )
}

/** Each paired server's switch as this computer keeps it, by environment id; re-read when a
 *  server's prompt is answered anywhere. Nothing is read while `enabled` is false. */
export function usePairedServerAgentAccess(enabled: boolean): {
  servers: ReadonlyMap<string, PairedServerListItem>
  setAccess: (environmentId: string, allowed: boolean) => void
} {
  const [servers, setServers] = useState(NO_SERVERS)
  const read = useCallback(() => {
    callRuntimeRpc(ownBotHost().target, 'pairedServerAsks.servers', {})
      .then((result) => {
        const parsed = PairedServerServersResult.parse(result).servers
        setServers(new Map(parsed.map((server) => [server.environmentId, server])))
      })
      .catch((error: unknown) => {
        // An older Orca keeps no switch.
        if (!(error instanceof RuntimeRpcCallError && error.code === 'method_not_found')) {
          console.error('Failed to read paired server access:', error)
        }
      })
  }, [])
  useEffect(() => {
    if (!enabled) {
      return
    }
    read()
    return onBotsChanged(read, LOCAL_EXECUTION_HOST_ID, { kinds: ['chats'] })
  }, [enabled, read])
  const setAccess = useCallback(
    (environmentId: string, allowed: boolean) => {
      setServers((current) => {
        const server = current.get(environmentId)
        return server
          ? new Map(current).set(environmentId, {
              ...server,
              access: allowed ? 'allowed' : 'dismissed'
            })
          : current
      })
      setPairedServerAgentAccess(environmentId, allowed)
        .catch((error: unknown) =>
          toast.error(error instanceof Error ? error.message : String(error))
        )
        .finally(read)
    },
    [read]
  )
  return { servers, setAccess }
}
