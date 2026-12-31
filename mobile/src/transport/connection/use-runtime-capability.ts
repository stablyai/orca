import { useEffect, useState } from 'react'
import type { RpcClient } from '../rpc/rpc-client-contract'
import { startRuntimeCapabilityProbe } from './runtime-capability-probe'

/** Whether the host advertises `capability`: false until it says so, then its last answer while it is out of reach. */
export function useRuntimeCapability(
  client: RpcClient | null,
  connected: boolean,
  capability: string
): boolean {
  const [answer, setAnswer] = useState<{
    client: RpcClient
    capability: string
    supported: boolean
  } | null>(null)

  useEffect(() => {
    if (!client || !connected) {
      return
    }
    return startRuntimeCapabilityProbe(client, (capabilities) => {
      setAnswer({ client, capability, supported: capabilities.includes(capability) })
    })
  }, [client, connected, capability])

  return answer?.client === client && answer.capability === capability && answer.supported
}
