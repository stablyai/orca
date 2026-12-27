import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { botHostTarget, ownBotHost } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  PairedServerServersResult,
  type PairedServerListItem
} from '../../../../../shared/rpc-contract/paired-server-asks-params'
import { errorMessage } from '../../../../../shared/errors/error-message'

const NO_SERVERS: ReadonlyMap<string, PairedServerListItem> = new Map()

/** Lets a paired server's agents message agents on this computer, or on another agent host here
 *  (WSL, a headless server) paired to that server, or stops them. */
export async function setPairedServerAgentAccess(
  environmentId: string,
  allowed: boolean,
  hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
): Promise<void> {
  await callRuntimeRpc(botHostTarget(hostId), 'pairedServerAsks.setServerAccess', {
    environmentId,
    allowed
  })
}

/** Each paired server's switch as this computer keeps it, by environment id; read again when the
 *  paired servers change (one is added or removed) and when a server's prompt is answered anywhere. */
export function usePairedServerAgentAccess(environmentIds: readonly string[]): {
  servers: ReadonlyMap<string, PairedServerListItem>
  setAccess: (environmentId: string, allowed: boolean) => void
} {
  const [servers, setServers] = useState(NO_SERVERS)
  // Only the latest read lands, so a slow earlier one never undoes a switch just flipped.
  const latestRead = useRef(0)
  // Writes go one at a time, so a quick off-then-on keeps the last choice.
  const writes = useRef<Promise<unknown>>(Promise.resolve())
  const read = useCallback(() => {
    const readId = ++latestRead.current
    callRuntimeRpc(ownBotHost().target, 'pairedServerAsks.servers', {})
      .then((result) => {
        if (readId !== latestRead.current) {
          return
        }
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
  const pairedKey = environmentIds.join('\n')
  useEffect(() => {
    read()
    return onBotsChanged(read, LOCAL_EXECUTION_HOST_ID, { kinds: ['chats'] })
  }, [read, pairedKey])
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
      latestRead.current += 1
      writes.current = writes.current
        .then(() => setPairedServerAgentAccess(environmentId, allowed))
        .catch((error: unknown) => toast.error(errorMessage(error)))
        .finally(read)
    },
    [read]
  )
  return { servers, setAccess }
}
