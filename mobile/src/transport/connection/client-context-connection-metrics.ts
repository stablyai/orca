import { useEffect, useState } from 'react'
import { recomputeOn } from '../../hooks/recompute-on'
import { useCalmConnectionState } from './calm-connection-state'
import { useRpcClientContext } from './client-context'
import type { ConnectionState } from './connection-state'
import type { RpcClientContextValue } from './rpc-client-context-contract'
import type { RelayHostReachability } from '../relay/relay-host-reachability'
import type { MobileConnectionPath } from './stable-logical-rpc-client'

export function useReconnectAttempt(hostId: string | undefined): number {
  return useHostMetric(hostId, (context, id) => context.getReconnectAttempt(id), 0)
}

export function useLastConnectedAt(hostId: string | undefined): number | null {
  return useHostMetric(hostId, (context, id) => context.getLastConnectedAt(id), null)
}

export function useConnectionPathStatus(hostId: string | undefined): {
  activePath: MobileConnectionPath
  pendingPath: MobileConnectionPath | null
} {
  return useHostMetric(
    hostId,
    (context, id) => ({
      activePath: context.getActivePath(id),
      pendingPath: context.getPendingPath(id)
    }),
    { activePath: 'lan', pendingPath: null }
  )
}

function useHostMetric<T>(
  hostId: string | undefined,
  read: (context: RpcClientContextValue, hostId: string) => T,
  fallback: T
): T {
  const context = useRpcClientContext()
  const [updates, force] = useState(0)
  useEffect(() => {
    if (!hostId) {
      return
    }
    return context.subscribeHostState(hostId, () => force((count) => count + 1))
  }, [context, hostId])
  // `context` is a stable object, so without the count the first reading would be kept for good.
  return hostId ? recomputeOn([updates], () => read(context, hostId)) : fallback
}

/**
 * What a screen gives classifyConnection beside the client state, from one subscription so it can't render
 * half an escalation. A drop that may still heal counts as early dialing, or a few quick failures would
 * flash a warning; what Relay says of the computer itself shows at once.
 */
export function useHostConnectionInputs(hostId: string | undefined): HostConnectionInputs {
  const { state, ...inputs } = useHostMetric<HostConnectionInputs & { state: ConnectionState }>(
    hostId,
    (context, id) => ({
      state: context.getState(id),
      reconnectAttempts: context.getReconnectAttempt(id),
      lastConnectedAt: context.getLastConnectedAt(id),
      pendingPath: context.getPendingPath(id),
      pairingRejected: context.isPairingRejected(id),
      relayHostReachability: context.getRelayHostReachability(id)
    }),
    NO_HOST
  )
  const brief = useCalmConnectionState(state, inputs.lastConnectedAt, hostId) === 'connected'
  return brief ? withoutPassingFailures(inputs) : inputs
}

function withoutPassingFailures(inputs: HostConnectionInputs): HostConnectionInputs {
  return {
    ...inputs,
    reconnectAttempts: 0,
    relayHostReachability:
      inputs.relayHostReachability === 'unreachable' ? 'connecting' : inputs.relayHostReachability
  }
}

export type HostConnectionInputs = {
  reconnectAttempts: number
  lastConnectedAt: number | null
  pendingPath: MobileConnectionPath | null
  pairingRejected: boolean
  relayHostReachability: RelayHostReachability
}

const NO_HOST: HostConnectionInputs & { state: ConnectionState } = {
  state: 'disconnected',
  reconnectAttempts: 0,
  lastConnectedAt: null,
  pendingPath: null,
  pairingRejected: false,
  relayHostReachability: 'connecting'
}
