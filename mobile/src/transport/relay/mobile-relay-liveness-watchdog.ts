import {
  livenessProbeFrame,
  RpcSessionLivenessWatchdog
} from '../rpc/rpc-session-liveness-watchdog'
import type { ConnectionLogSink } from '../../diagnostics/connection/connection-log-types'
import type { RpcRequestFrame } from '../rpc/rpc-envelope-fields'

export function createMobileRelayLivenessWatchdog(args: {
  logSessionId: string
  timeoutMessage: string
  requestTimeoutMs: number
  hasWrittenPending: () => boolean
  isConnected: () => boolean
  sendFrame: (frame: RpcRequestFrame) => boolean
  onLog?: ConnectionLogSink
  onTerminate: () => void
}): RpcSessionLivenessWatchdog {
  let logSequence = 0
  return new RpcSessionLivenessWatchdog({
    transport: 'relay',
    // A link silent past the request timeout carries no reply the phone still awaits.
    isLinkBusy: (framesArrived, silentMs) =>
      framesArrived || (silentMs < args.requestTimeoutMs && args.hasWrittenPending()),
    idleProbeMs: 15_000,
    probeTimeoutMs: 4_000,
    missedProbeLimit: 2,
    voluntaryProbeMinIntervalMs: 10_000,
    sendProbe: (_identity, id) => args.isConnected() && args.sendFrame(livenessProbeFrame(id)),
    onTimeout: (evidence) =>
      args.onLog?.({
        id: `relay-liveness-${args.logSessionId}-${++logSequence}`,
        ts: Date.now(),
        level: 'error',
        code: 'liveness-timeout',
        path: 'relay',
        message: args.timeoutMessage,
        detail: `${evidence.reason}; ${evidence.missedProbes}/${evidence.missedProbeLimit} probes missed; last authenticated activity ${evidence.lastInboundAgeMs}ms ago`
      }),
    terminate: args.onTerminate
  })
}
