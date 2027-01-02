import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { receiptFeed } from './receipt-feed'
import { isRuntimeRelayEndpoint } from '#shared/remote-runtime/pairing/runtime-relay-endpoint'
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { sendRemoteRuntimeRequestOnSocket } from '#shared/remote-runtime/requests/remote-runtime-request-socket'
import { isHostKeyMismatchError } from '#shared/remote-runtime/requests/remote-runtime-request-frames'
import { REMOTE_RUNTIME_SHARED_CONTROL_CAPABILITY } from '#shared/remote-runtime/protocol/host-runtime-capabilities'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '#shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import {
  getOrcadSshDeployment,
  getPreferredPairedRuntimeConnection,
  isWslHostRuntimeEnvironment,
  type KnownRuntimeEnvironment
} from '#shared/remote-runtime/host-catalog/runtime-environments'
import { managedOrcadRefusalNeedingUserCode } from '../../../managed-server/lifecycle/orcad-managed-tunnel-identity'
import { recoverRefusedPairing } from '../pairing/runtime-environment-pairing-refusal-registry'
import { recordRuntimeEnvironmentUsage } from '#shared/remote-runtime/host-store/runtime-environment-usage-record'
import { RuntimeHostStatusOwner } from '#shared/remote-runtime/host-status/runtime-host-status-owner'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  isRuntimeHostPairingRefused,
  RUNTIME_HOST_STATUS_CHANNEL,
  type RuntimeHostStatusSnapshot,
  runtimeHostStatusError,
  runtimeHostStatusFailure,
  type RuntimeHostStatusResponse
} from '#shared/remote-runtime/host-status/runtime-host-status'
import {
  applyRuntimeEnvironmentCapabilityVerdict,
  getAcceptedRuntimeEnvironmentCapabilityOutcome,
  getRuntimeEnvironmentCapabilityIncarnation,
  captureRuntimeEnvironmentCapabilityEvidence
} from '../connections/runtime-environment-capability-evidence'
import { isRuntimeEnvironmentManuallyDisconnected } from '../connectivity/runtime-environment-manual-disconnect'
import { runtimeEnvironmentChangedFailure } from '../requests/runtime-environment-revision-guard'
import { resolveManagedRuntimeEnvironment } from '../managed-orcad/runtime-environment-managed-tunnel'
import { isRecipeVmEnvironmentAsleep } from '../../../ephemeral-vm/recipe-vm-asleep'
import {
  isRuntimeEnvironmentUnanswered,
  noteRuntimeEnvironmentStatusContact
} from './runtime-environment-contact-loss'
import {
  RUNTIME_ENVIRONMENT_ASLEEP_ERROR_CODE,
  RUNTIME_ENVIRONMENT_ASLEEP_MESSAGE
} from '#shared/remote-runtime/recipe-vm-wake'
import { pairedRuntimeConnectionToken } from '#shared/remote-runtime/pairing/paired-runtime-connection'
import { sharedHostEnvironment } from '#shared/remote-runtime/pairing/shared-host-keys'
import { isTeammateViewOwner } from '#shared/workspace/identity/teammate-view-owner-name'
import { createHostRecoveryTracker } from '../../../telemetry/remote-outcome-rollup'

const statusListeners = new Set<(snapshot: RuntimeHostStatusSnapshot) => void>()

export function onRuntimeEnvironmentStatusPublished(
  listener: (snapshot: RuntimeHostStatusSnapshot) => void
): () => void {
  statusListeners.add(listener)
  return () => statusListeners.delete(listener)
}

/** SSH-managed servers recover pairing automatically; failed repair keeps authentication blocked. */
async function answerRefusedPairing(
  environment: KnownRuntimeEnvironment,
  refused: RuntimeHostStatusResponse
): Promise<RuntimeHostStatusResponse> {
  const recovery = recoverRefusedPairing(environment.id)
  if (!recovery) {
    return refused
  }
  let outcome: 'built' | 'repaired' | null
  try {
    outcome = await recovery
  } catch (error) {
    const code = managedOrcadRefusalNeedingUserCode(error)
    return code && error instanceof Error
      ? runtimeHostStatusFailure(code, error.message)
      : runtimeHostStatusError(error)
  }
  if (outcome === null) {
    return refused
  }
  // Rebuild re-proved the server, making refusal stale; only re-pairing retires this status owner.
  return runtimeEnvironmentChangedFailure(environment, 'status.get', outcome === 'repaired')
}

/**
 * Whether a status probe goes over the host's control connection: a host paired over Relay always
 * (its link is the only way there, and opening it makes it the host's one link), any other once
 * that connection is ready and proven.
 */
function statusProbeRidesControl(
  connection: { endpoint: string },
  controlReady: boolean,
  controlProven: boolean
): boolean {
  return isRuntimeRelayEndpoint(connection.endpoint) || (controlReady && controlProven)
}

export function createRuntimeEnvironmentStatusOwner(
  userDataPath: string,
  environment: KnownRuntimeEnvironment,
  transport: {
    isReady: () => boolean
    request: (signal: AbortSignal) => Promise<RuntimeHostStatusResponse>
    establish: () => void
    pause: () => void
    noteHostCapabilities: (capabilities: readonly string[] | undefined) => void
  }
): RuntimeHostStatusOwner {
  const connection = getPreferredPairedRuntimeConnection(environment)
  let evidence = captureRuntimeEnvironmentCapabilityEvidence(environment.id, connection)
  let clearedInstallationOnRefusal = false
  const probe = async (signal: AbortSignal): Promise<RuntimeHostStatusResponse> => {
    const incarnation = getRuntimeEnvironmentCapabilityIncarnation(environment.id)
    const isCurrent = (): boolean =>
      getRuntimeEnvironmentCapabilityIncarnation(environment.id) === incarnation
    // A sleeping VM's health probe would be the dial that wakes it; answer without dialing.
    // (A tunnelled server is refused the same way by its preparation below.)
    if (await isRecipeVmEnvironmentAsleep(userDataPath, environment.id)) {
      return runtimeHostStatusFailure(
        RUNTIME_ENVIRONMENT_ASLEEP_ERROR_CODE,
        RUNTIME_ENVIRONMENT_ASLEEP_MESSAGE
      )
    }
    signal.throwIfAborted()
    if (!isCurrent()) {
      return runtimeEnvironmentChangedFailure(environment, 'status.get')
    }
    if (environment.connectionDependency === 'ssh-tunnel') {
      try {
        await resolveManagedRuntimeEnvironment(userDataPath, environment.id)
      } catch (error) {
        const code = managedOrcadRefusalNeedingUserCode(error)
        if (code && error instanceof Error) {
          return runtimeHostStatusFailure(code, error.message)
        }
        throw error
      }
      if (!isCurrent()) {
        return runtimeEnvironmentChangedFailure(environment, 'status.get')
      }
      signal.throwIfAborted()
    }
    evidence = captureRuntimeEnvironmentCapabilityEvidence(environment.id, connection)
    let response: RuntimeHostStatusResponse
    let wrongServer = false
    try {
      response = await (statusProbeRidesControl(
        connection,
        transport.isReady(),
        getAcceptedRuntimeEnvironmentCapabilityOutcome(environment.id, connection, null)?.kind ===
          'supported'
      )
        ? transport.request(signal)
        : sendRemoteRuntimeRequestOnSocket<Extract<RpcResultByMethod['status.get'], RuntimeStatus>>(
            connection,
            'status.get',
            undefined,
            15_000,
            undefined,
            undefined,
            signal,
            ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES,
            undefined,
            undefined
          ))
    } catch (error) {
      response = runtimeHostStatusError(error)
      // The tunnel led to another Orca; rebuilding it tells that from a replaced server.
      wrongServer =
        environment.connectionDependency === 'ssh-tunnel' && isHostKeyMismatchError(error)
      if (!wrongServer && (response.ok || response.error.code !== 'unauthorized')) {
        throw error
      }
    }
    if (!isCurrent()) {
      return runtimeEnvironmentChangedFailure(environment, 'status.get')
    }
    return !response.ok && (wrongServer || response.error.code === 'unauthorized')
      ? answerRefusedPairing(environment, response)
      : response
  }
  const recoverHungStart = async (): Promise<string | undefined> => {
    if (await isRecipeVmEnvironmentAsleep(userDataPath, environment.id)) {
      return undefined
    }
    const { recoverHungManagedOrcadStart } =
      await import('../../../managed-server/lifecycle/orcad-managed-tunnel')
    const { recovered, seen } = await recoverHungManagedOrcadStart(userDataPath, environment.id)
    if (recovered) {
      transport.establish()
    }
    return seen
  }
  const isSharedHost =
    !isTeammateViewOwner(environment.id) && Boolean(sharedHostEnvironment(environment.id))
  const isWslHost = isWslHostRuntimeEnvironment(environment)
  let observeRecovery = !isSharedHost && !isWslHost ? createHostRecoveryTracker() : null
  return new RuntimeHostStatusOwner({
    environmentId: environment.id,
    pairingRevision: environment.pairingRevision ?? environment.createdAt,
    ...(isSharedHost ? { sharedHost: true } : {}),
    ...(environment.connectionDependency === 'ssh-tunnel' && getOrcadSshDeployment(environment)
      ? { recoverHungStart }
      : {}),
    // A WSL host is dialed over loopback, so a lost network never reads as its silence.
    ...(isWslHost ? { isUnanswered: () => isRuntimeEnvironmentUnanswered(environment.id) } : {}),
    // Each probe's outcome is evidence for whether the server's host is still there (#34089).
    request: async (signal) => {
      try {
        const response = await probe(signal)
        if (
          observeRecovery &&
          !signal.aborted &&
          !response.ok &&
          response.error.code === RUNTIME_ENVIRONMENT_ASLEEP_ERROR_CODE
        ) {
          observeRecovery = createHostRecoveryTracker()
        }
        noteRuntimeEnvironmentStatusContact(environment.id, response)
        return response
      } catch (error) {
        // A malformed reply still came from the server; the owner blocks on it.
        if (!signal.aborted && !(error instanceof TypeError || error instanceof SyntaxError)) {
          noteRuntimeEnvironmentStatusContact(environment.id, runtimeHostStatusError(error))
        }
        throw error
      }
    },
    verified: (response, active) => {
      const capable =
        response.result.capabilities?.includes(REMOTE_RUNTIME_SHARED_CONTROL_CAPABILITY) ?? false
      if (capable && active) {
        transport.noteHostCapabilities(response.result.capabilities)
      }
      const accepted = applyRuntimeEnvironmentCapabilityVerdict({
        evidence,
        verdict: capable ? 'capable' : 'absent',
        runtimeId: response._meta.runtimeId
      })
      if (accepted && active && !isRuntimeEnvironmentManuallyDisconnected(environment.id)) {
        clearedInstallationOnRefusal = false
        recordRuntimeEnvironmentUsage(userDataPath, environment.id, {
          runtimeId: response._meta.runtimeId,
          hostPlatform: response.result.hostPlatform,
          pairedDeviceId: response.result.pairedDeviceId,
          installationId: response.result.hostDescriptor?.installationId ?? null,
          pairingDeviceToken: pairedRuntimeConnectionToken(connection)
        })
        if (capable) {
          transport.establish()
        } else {
          transport.pause()
        }
      }
      return capable && active
    },
    publish: (snapshot) => {
      // Clear persisted installationId on refusal so a later desktop restart never advertises a revoked server.
      if (!clearedInstallationOnRefusal && isRuntimeHostPairingRefused({ snapshot })) {
        clearedInstallationOnRefusal = true
        recordRuntimeEnvironmentUsage(userDataPath, environment.id, {
          installationId: null,
          pairingDeviceToken: pairedRuntimeConnectionToken(connection)
        })
      }
      receiptFeed.status?.(snapshot)
      stripReceiptToken(snapshot)
      getRuntimeDesktopSurface().sendToRenderers?.(RUNTIME_HOST_STATUS_CHANNEL, snapshot)
      for (const listener of statusListeners) {
        listener(snapshot)
      }
      try {
        observeRecovery?.(snapshot)
      } catch {}
    }
  })
}

function stripReceiptToken(snapshot: RuntimeHostStatusSnapshot) {
  if (snapshot.status && 'agentCliReceiptToken' in snapshot.status) {
    // Drop the transport hint from the owner's replay cache as well as the broadcast.
    delete snapshot.status.agentCliReceiptToken
  }
}
