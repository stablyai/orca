import { useCallback, useEffect, useState } from 'react'
import { lateReads } from '../../query/askable-reads'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useOptionalRpcClientContext } from '../../transport/connection/rpc-client-context-contract'

// Past this an answer is late, and a person needs to hear so before the connection gives up at 30 s.
const SLOW_WAIT_MS = 8_000

function canRedial(client: RpcClient): boolean {
  const state = client.getState()
  return state !== 'connected' && state !== 'auth-failed'
}

/**
 * A wait that has outlasted an ordinary answer. Its `retry` checks the link and asks again for what is late; null
 * when there is nothing to ask again, so no button is offered that does nothing.
 */
export function useSlowWait(onRetry?: () => void): { slow: boolean; retry: (() => void) | null } {
  const connections = useOptionalRpcClientContext()
  const [wait, setWait] = useState<'ordinary' | 'slow' | 'slow-askable'>('ordinary')
  const ordinary = wait === 'ordinary'
  useEffect(() => {
    if (!ordinary) {
      return undefined
    }
    const timer = setTimeout(() => {
      const down = connections?.getAllClients().some(({ client }) => canRedial(client))
      setWait(down || lateReads().length > 0 ? 'slow-askable' : 'slow')
    }, SLOW_WAIT_MS)
    return () => clearTimeout(timer)
  }, [connections, ordinary])
  const retry = useCallback(() => {
    setWait('ordinary')
    for (const { client } of connections?.getAllClients() ?? []) {
      if (canRedial(client)) {
        client.notifyForeground('app-resume')
      } else {
        // Ends a silently dead link in seconds; the reconnect then reads again by itself.
        client.probeLivenessNow?.()
      }
    }
    for (const read of lateReads()) {
      read.ask()
    }
    onRetry?.()
  }, [connections, onRetry])
  return { slow: !ordinary, retry: onRetry || wait === 'slow-askable' ? retry : null }
}
