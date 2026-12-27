import { selectDialableRelayCredentials } from '../relay/mobile-relay-credential-selection'
import * as recoveryPresentation from '../relay/mobile-relay-recovery-presentation'
import * as relayDiagnosticLog from '../../diagnostics/connection/mobile-relay-diagnostic-log'
import { liveRelayLeaseExpiry, suspendRelayIfStillConnected } from './mobile-relay-replacement'
import type { MobileRelayCredentialBundle } from '../../host-credentials/mobile-relay-credential-bundle'
import type { RelayReconnectController } from '../relay/mobile-relay-reconnect-controller'
import { MobileRelaySessionEstablisher } from '../relay/mobile-relay-session-establisher'
import { MobileEndpointCredentialRotator } from './mobile-endpoint-credential-rotator'
import type { MobileEndpointSupervisorDependencies } from './mobile-endpoint-supervisor-contract'
import type { MobileEndpointHysteresis } from './mobile-endpoint-hysteresis'
import type { RelayLeaseRotationTimer } from '../relay/mobile-relay-lease-rotation-timer'
import type { DirectReturnProbe } from '../relay/mobile-direct-return-probe'
import type { MobileRelayEndpoint } from '../../../../src/shared/remote-runtime/relay/mobile-relay-credential-contract'
import type { StableLogicalRpcClient } from './stable-logical-rpc-client'
import type { RelayRecoveryLog } from '../../diagnostics/connection/mobile-relay-recovery-log'

export function createSupervisorSessionEstablisher(args: {
  logical: StableLogicalRpcClient
  controller: RelayReconnectController
  dependencies: MobileEndpointSupervisorDependencies
  hostId: string
  relay: MobileRelayEndpoint
  hysteresis: MobileEndpointHysteresis
  leaseRotation: RelayLeaseRotationTimer
  directProbe: () => DirectReturnProbe
  isActive: () => boolean
  isForeground: () => boolean
  isStopped: () => boolean
  bundle: () => MobileRelayCredentialBundle | null
  adoptBundle: (bundle: MobileRelayCredentialBundle) => void
  clearRotationPending: () => void
  logRelay: RelayRecoveryLog
  subscribeAbort?: (check: () => void) => () => void
}): MobileRelaySessionEstablisher {
  return new MobileRelaySessionEstablisher({
    logical: args.logical,
    controller: args.controller,
    openRelay: args.dependencies.openRelay,
    randomBytes: args.dependencies.randomBytes,
    // Observers adopt the lease in memory only. The front process owns durable transitions.
    writeBundle: args.dependencies.writeBundle ?? (async () => {}),
    isActive: args.isActive,
    isForeground: args.isForeground,
    isStopped: args.isStopped,
    hostId: args.hostId,
    relay: args.relay,
    resolveRelay: args.dependencies.resolveRelay,
    setRelayRouting: args.dependencies.setRelayRouting,
    bundle: args.bundle,
    adoptBundle: args.adoptBundle,
    recordMigration: (fromLiveDirect) => {
      args.controller.failureCount.handoffs.noteConnected()
      args.controller.failureCount.resetSpareFailures()
      args.clearRotationPending()
      args.hysteresis.recordRelayTakeover(args.dependencies.now(), fromLiveDirect)
      relayDiagnosticLog.logRelayConnected(args.logRelay)
    },
    scheduleLease: (expiry) =>
      args.leaseRotation.scheduleFromLease(
        liveRelayLeaseExpiry(args.logical, args.isStopped(), expiry)
      ),
    scheduleDirectProbe: () => args.directProbe().schedule(),
    onBookkeepingError: (error) =>
      args.logRelay('relay bookkeeping failed after migration', error.message.slice(0, 80)),
    onDialFailure: (error) => relayDiagnosticLog.logRelayDialFailure(args.logRelay, error),
    subscribeAbort: args.subscribeAbort
  })
}

export function createSupervisorCredentialRotator(args: {
  logical: StableLogicalRpcClient
  dependencies: MobileEndpointSupervisorDependencies
  controller: RelayReconnectController
  sessionEstablisher: MobileRelaySessionEstablisher
  isStopped: () => boolean
  isActive: () => boolean
  bundle: () => MobileRelayCredentialBundle | null
  adoptBundle: (bundle: MobileRelayCredentialBundle) => void
  recoverRelay: () => Promise<void>
}): MobileEndpointCredentialRotator {
  return new MobileEndpointCredentialRotator({
    logical: args.logical,
    dependencies: args.dependencies,
    isStopped: args.isStopped,
    bundle: args.bundle,
    adoptBundle: args.adoptBundle,
    adoptRelay: (resolved) => args.sessionEstablisher.adoptRelay(resolved),
    completeCredentialRefresh: () => args.controller.completeCredentialRefresh(),
    recoverIfNeeded: () => {
      if (args.isActive() && args.controller.needsRecovery(args.logical.getState())) {
        void args.recoverRelay()
      }
    }
  })
}

export type RelayRecoveryDialOutcome = {
  clearPendingReplace: boolean
  setPendingReplace: boolean
  retryAfterOperation: boolean
  withdrewWithoutDial: boolean
}

const withdrawn: RelayRecoveryDialOutcome = {
  clearPendingReplace: false,
  setPendingReplace: false,
  retryAfterOperation: false,
  withdrewWithoutDial: true
}

export async function executeRelayRecoveryDial(args: {
  getBundle: () => MobileRelayCredentialBundle | null
  forceReplacement: boolean
  ownsRecovery: boolean
  endsWithSession: boolean
  isCancelled: () => boolean
  extraAbort: () => boolean
  logical: StableLogicalRpcClient
  relayReconnect: RelayReconnectController
  sessionEstablisher: MobileRelaySessionEstablisher
  readBundle: () => Promise<MobileRelayCredentialBundle | null>
  adoptBundle: (bundle: MobileRelayCredentialBundle | null) => void
  isActive: () => boolean
  logRelay: RelayRecoveryLog
}): Promise<RelayRecoveryDialOutcome> {
  const initialBundle = args.getBundle()
  const selection = await selectDialableRelayCredentials({
    bundle: initialBundle,
    controller: args.relayReconnect,
    readBundle: args.readBundle,
    onAdoptedFresherBundle: () => args.logRelay('adopted fresher durable credential bundle')
  })
  // Adopt only if disk restored a newer bundle and no concurrent direct rotation replaced memory mid-read.
  if (
    selection.bundle !== null &&
    selection.bundle !== initialBundle &&
    args.getBundle() === initialBundle
  ) {
    args.adoptBundle(selection.bundle)
  }
  if (selection.credentials.length === 0) {
    // A pre-background miss must not put the queued foreground recovery on a slow reprobe.
    if (args.isCancelled()) {
      return withdrawn
    }
    args.logical.setRecoveryPath(null)
    relayDiagnosticLog.logRelayCredentialUnavailable(args.logRelay, selection.bundle !== null)
    args.relayReconnect.armCredentialReprobe()
    return {
      clearPendingReplace: false,
      setPendingReplace: args.ownsRecovery,
      retryAfterOperation: false,
      withdrewWithoutDial: false
    }
  }
  const recoveryNeeded =
    args.forceReplacement || args.relayReconnect.needsRecovery(args.logical.getState())
  if (!args.isActive() || !recoveryNeeded || args.extraAbort()) {
    return withdrawn
  }
  args.logical.setRecoveryPath('relay', args.relayReconnect.failureCount.current())
  // A network spare leaves the handoff to the real recovery, whose waits stay as they are without a spare.
  if (!args.endsWithSession) {
    args.relayReconnect.failureCount.handoffs.beginDial()
  }
  const dialed = await args.sessionEstablisher.dialEligible(
    selection.credentials,
    args.extraAbort,
    args.endsWithSession
  )
  if (dialed.outcome === 'established') {
    return {
      clearPendingReplace: true,
      setPendingReplace: false,
      retryAfterOperation: args.logical.getState() !== 'connected',
      withdrewWithoutDial: false
    }
  }
  // A network spare that failed as the session ended says nothing about the recovery that now follows.
  if (
    dialed.outcome === 'aborted' ||
    (args.endsWithSession && args.logical.getState() !== 'connected')
  ) {
    args.logical.setRecoveryPath(null)
    return withdrawn
  }
  const scheduleRetry = (!args.forceReplacement || args.ownsRecovery) && args.isActive()
  const spare =
    args.forceReplacement &&
    !args.ownsRecovery &&
    args.logical.getActivePath() === 'relay' &&
    args.logical.getState() === 'connected'
  args.relayReconnect.registerFailure(dialed.error, scheduleRetry, { ...dialed, spare })
  recoveryPresentation.clearIfCredentialBlocked(args.logical, args.relayReconnect)
  if (args.ownsRecovery) {
    suspendRelayIfStillConnected(args.relayReconnect, args.logical)
  }
  return {
    clearPendingReplace: false,
    setPendingReplace: false,
    retryAfterOperation: false,
    withdrewWithoutDial: false
  }
}
