import { useEffect, useState } from 'react'
import { CALM_STATUS_REVEAL_DELAY_MS } from '../../../../src/shared/remote-runtime/connection-status/calm-status-reveal'
import type { Translate } from '../../i18n/mobile-i18n'
import { recomputeOn } from '../../hooks/recompute-on'
import { classifyConnection, isConnectionDialing } from './connection-health'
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
export function useHostConnectionInputs(
  hostId: string | undefined
): HostConnectionInputs & { recovering: boolean; pairedConnected: boolean } {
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
  return {
    ...inputs,
    pairedConnected: state === 'connected',
    recovering: brief && state !== 'connected',
    reconnectAttempts: brief ? 0 : inputs.reconnectAttempts,
    relayHostReachability:
      brief && inputs.relayHostReachability === 'unreachable'
        ? 'connecting'
        : inputs.relayHostReachability
  }
}

/** An empty screen can wait for a dial or a brief drop, unless the host already reported an outage. */
export function useHostScreenConnection(
  state: ConnectionState,
  inputs: ReturnType<typeof useHostConnectionInputs>,
  t: Translate,
  emptyHostId: string | undefined,
  reconnect?: (() => void) | null
) {
  const verdict = classifyConnection({ state, ...inputs }, t)
  const recovering = inputs.recovering && verdict.kind === 'normal'
  const dialing = isConnectionDialing(verdict)
  // One dial can outlast the grace period. Keep Reconnect reachable even on the first attempt.
  const waitingHost = !inputs.pairedConnected && (dialing || recovering) ? emptyHostId : undefined
  const [stalled, setStalled] = useState<string>()
  if (stalled && stalled !== waitingHost) {
    setStalled(undefined)
  }
  useEffect(() => {
    if (!waitingHost || stalled) {
      return
    }
    const timer = setTimeout(() => setStalled(waitingHost), CALM_STATUS_REVEAL_DELAY_MS)
    return () => clearTimeout(timer)
  }, [waitingHost, stalled])
  const onReconnect =
    stalled && reconnect
      ? () => {
          setStalled(undefined)
          reconnect()
        }
      : reconnect
  return { verdict, recovering, waiting: recovering || (dialing && !stalled), onReconnect }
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
