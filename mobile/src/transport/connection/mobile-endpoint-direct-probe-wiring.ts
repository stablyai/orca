import { MobileEndpointNudgeRouter } from './mobile-endpoint-nudge-router'
import { DirectReturnProbe } from '../relay/mobile-direct-return-probe'
import { sampleRoundTripMs } from '../relay/mobile-direct-path-latency'
import type { MobileEndpointSupervisorDependencies } from './mobile-endpoint-supervisor-contract'
import type { MobileEndpointHysteresis } from './mobile-endpoint-hysteresis'
import type { StableLogicalRpcClient } from './stable-logical-rpc-client'
import type { MobileRelayBackgroundGrace, RelayHedge } from '../relay/mobile-relay-background-grace'
import type { MobileRelayDirectGraceTimer } from '../relay/mobile-relay-direct-grace-timer'
import type { RelayReconnectController } from '../relay/mobile-relay-reconnect-controller'
import type { MobileEndpointCredentialRotator } from './mobile-endpoint-credential-rotator'
import type { MobileRelayCredentialBundle } from '../../host-credentials/mobile-relay-credential-bundle'
import type { RelayRecoveryLog } from '../../diagnostics/connection/mobile-relay-recovery-log'
import * as recoveryPresentation from '../relay/mobile-relay-recovery-presentation'
import * as relayDiagnosticLog from '../../diagnostics/connection/mobile-relay-diagnostic-log'
import type { ConnectionState } from './connection-state'

export type SupervisorOperationOwner = 'none' | 'relay' | 'direct-probe'

export function createSupervisorDirectReturnProbe(args: {
  dependencies: MobileEndpointSupervisorDependencies
  hysteresis: MobileEndpointHysteresis
  logical: StableLogicalRpcClient
  isActive: () => boolean
  isOperationInFlight: () => boolean
  directGrace: () => MobileRelayDirectGraceTimer
  onBeginOperation: () => void
  onEndOperation: () => void
  onDirectMigrated: () => Promise<void>
  logRelay: RelayRecoveryLog
}): DirectReturnProbe {
  return new DirectReturnProbe(args.dependencies, {
    hysteresis: args.hysteresis,
    canSchedule: () =>
      !args.dependencies.directUnavailable &&
      args.isActive() &&
      args.logical.getActivePath() === 'relay',
    canAttempt: () =>
      args.isActive() && !args.isOperationInFlight() && args.logical.getActivePath() === 'relay',
    adoptsAtOnce: () =>
      !!args.dependencies.directFallback || args.logical.getState() !== 'connected',
    sampleRelayRoundTripMs: (signal) =>
      sampleRoundTripMs(args.logical, args.dependencies.now, signal),
    onProbeResult: (reachable) => args.directGrace().recordDirectProbe(reachable),
    beginOperation: args.onBeginOperation,
    migrate: (client, path, abort) => args.logical.migrateTo(client, path, undefined, abort),
    onDirectMigrated: (path) => {
      relayDiagnosticLog.logDirectAdopted(args.logRelay, path)
      return args.onDirectMigrated()
    },
    afterProbe: args.onEndOperation
  })
}

export function createSupervisorNudgeRouter(args: {
  logical: StableLogicalRpcClient
  controller: RelayReconnectController
  isStopped: () => boolean
  isForeground: () => boolean
  setForeground: (foreground: boolean, fromBackground?: boolean) => void
  hedgeNetworkChange: () => void
  abortPendingRelay: () => void
  directProbe: () => DirectReturnProbe
  directGrace: () => MobileRelayDirectGraceTimer
  dependencies: Pick<MobileEndpointSupervisorDependencies, 'readLocalNetwork' | 'onNetworkMoved'>
}): MobileEndpointNudgeRouter {
  return new MobileEndpointNudgeRouter({
    logical: args.logical,
    controller: args.controller,
    isStopped: args.isStopped,
    isForeground: args.isForeground,
    setForeground: args.setForeground,
    hedgeNetworkChange: args.hedgeNetworkChange,
    scheduleDirectProbe: () => args.directProbe().schedule(0),
    readLocalNetwork: args.dependencies.readLocalNetwork,
    onNetworkChange: () => void args.directGrace().refreshLastGoodPath(),
    onNetworkMoved: () => {
      args.dependencies.onNetworkMoved?.()
      if (args.isForeground()) {
        args.directGrace().onNetworkMoved(args.abortPendingRelay)
      }
    },
    onLocalNetworkArrival: () => args.directProbe().arrive()
  })
}

export function createDialAbortController(): {
  epoch: () => number
  abortAll: () => void
  subscribe: (check: () => void) => () => void
} {
  let currentEpoch = 0
  const listeners = new Set<() => void>()
  return {
    epoch: () => currentEpoch,
    abortAll: () => {
      currentEpoch += 1
      listeners.forEach((listener) => listener())
    },
    subscribe: (check) => {
      listeners.add(check)
      return () => listeners.delete(check)
    }
  }
}

export function isForegroundHedgeSuperseded(
  logical: StableLogicalRpcClient,
  { inboundBefore, resumeGeneration }: RelayHedge
): boolean {
  const latestInbound = logical.getLastInboundAt?.()
  return (
    logical.getGeneration() !== resumeGeneration ||
    (logical.getActivePath() === 'relay' &&
      logical.getState() === 'connected' &&
      latestInbound != null &&
      latestInbound !== inboundBefore)
  )
}

// Logs the hedge once its dial starts (the recovery dial first checks the abort right before dialing),
// and its abort once the retained session answers or the direct path cut over.
export function trackForegroundHedge(
  logical: StableLogicalRpcClient,
  hedge: RelayHedge,
  log: RelayRecoveryLog
): { superseded: () => boolean; finish: () => void } {
  let fired = false
  let superseded = false
  return {
    superseded: () => {
      superseded ||= isForegroundHedgeSuperseded(logical, hedge)
      if (!fired && !superseded) {
        fired = true
        relayDiagnosticLog.logRelayForegroundHedge(log, 'fired')
      }
      return superseded
    },
    finish: () => {
      if (!fired || !superseded) {
        return
      }
      if (logical.getActivePath() !== 'relay') {
        relayDiagnosticLog.logRelayForegroundHedge(log, 'direct-won')
      } else if (
        logical.getGeneration() === hedge.resumeGeneration &&
        logical.getState() === 'connected'
      ) {
        // A new relay generation is the hedge itself winning, not an abort.
        relayDiagnosticLog.logRelayForegroundHedge(log, 'relay-answered')
      }
    }
  }
}

export type SupervisorRuntime = {
  logical: StableLogicalRpcClient
  backgroundGrace: MobileRelayBackgroundGrace
  directGrace: MobileRelayDirectGraceTimer
  directProbe: DirectReturnProbe
  relayReconnect: RelayReconnectController
  credentialRotator: MobileEndpointCredentialRotator
  getBundle: () => MobileRelayCredentialBundle | null
  clearPendingReplace: () => void
  logRelay: RelayRecoveryLog
}

export function bindSupervisorLogicalState(
  runtime: SupervisorRuntime,
  connectedGenerationAtStart: number | null
): () => void {
  const unsubscribe = runtime.logical.onStateChange((state) =>
    handleSupervisorLogicalStateChange({ state, ...runtime })
  )
  if (
    runtime.logical.getState() === 'connected' &&
    runtime.logical.getGeneration() !== connectedGenerationAtStart
  ) {
    handleSupervisorLogicalStateChange({ state: 'connected', ...runtime })
  }
  return unsubscribe
}

export function handleSupervisorLogicalStateChange(args: {
  state: ConnectionState
  logical: StableLogicalRpcClient
  backgroundGrace: MobileRelayBackgroundGrace
  directGrace: MobileRelayDirectGraceTimer
  directProbe: DirectReturnProbe
  relayReconnect: RelayReconnectController
  credentialRotator: MobileEndpointCredentialRotator
  getBundle: () => MobileRelayCredentialBundle | null
  clearPendingReplace: () => void
  logRelay: RelayRecoveryLog
}): void {
  if (args.state === 'connected') {
    args.backgroundGrace.clearHedge()
    args.directGrace.onConnected()
    if (args.logical.getActivePath() !== 'relay') {
      args.clearPendingReplace()
      void args.credentialRotator.rotateIfNeeded(args.relayReconnect.resetForDirectConnection())
    }
    args.directProbe.schedule()
  } else if (!args.backgroundGrace.isForeground()) {
    args.backgroundGrace.handleStateFailure()
  } else {
    recoveryPresentation.onActiveFailure(
      args.logical,
      args.relayReconnect,
      args.state,
      args.getBundle()
    )
    const relayFailure = args.relayReconnect.handleStateFailure(args.logical, args.state)
    relayDiagnosticLog.logRelayDialFailure(args.logRelay, relayFailure, 'active-session')
    if (args.logical.getActivePath() !== 'relay') {
      args.directGrace.arm()
    }
  }
}
