import { resolveEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { recordRuntimeEnvironmentUsage } from '../../../../shared/remote-runtime/host-store/runtime-environment-usage-record'
import {
  getOrcadSshDeployment,
  getPreferredPairedRuntimeConnection,
  getPreferredPairingOffer,
  type KnownRuntimeEnvironment
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { pairedRuntimeConnectionToken } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { REMOTE_RUNTIME_SHARED_CONTROL_CAPABILITY } from '../../../../shared/remote-runtime/protocol/host-runtime-capabilities'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { sendRemoteRuntimeRequestOnSocket } from '../../../../shared/remote-runtime/requests/remote-runtime-request-socket'
import {
  runtimeHostStatusError,
  type RuntimeHostStatusResponse
} from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { isTeammateViewOwner } from '../../../../shared/workspace/identity/teammate-view-owner-name'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import {
  applyRuntimeEnvironmentCapabilityVerdict,
  captureRuntimeEnvironmentCapabilityEvidence,
  getAcceptedRuntimeEnvironmentCapabilityOutcome,
  getRuntimeEnvironmentCapabilityIncarnation
} from '../connections/runtime-environment-capability-evidence'
import {
  getRemoteRuntimeSharedControlDiagnostics,
  getRuntimeEnvironmentStatusOwner,
  noteRemoteRuntimeOneLinkHostCapabilities,
  sendRemoteRuntimeSharedControlRequest
} from '../connections/runtime-environment-request-connections'
import {
  isRuntimeEnvironmentManuallyDisconnected,
  runtimeEnvironmentManualDisconnectReason
} from '../connectivity/runtime-environment-manual-disconnect'
import { runtimeEnvironmentChangedFailure } from '../requests/runtime-environment-revision-guard'
import { attachRemoteControlDiagnostics } from './runtime-environment-status-diagnostics'
import { statusProbeRidesControl } from './runtime-environment-status-owner'
import { withTailscaleHintForResponse } from '../requests/runtime-environment-tailscale-response'

const inFlightTeammateViewProbes = new Map<string, Promise<RuntimeHostStatusResponse>>()

/** Stateless status.get for a remote teammate view: proves transport capabilities without creating
 *  a host status owner or publishing host status snapshots. */
export async function probeTeammateViewStatus(
  userDataPath: string,
  environment: KnownRuntimeEnvironment,
  timeoutMs = 15_000,
  signal?: AbortSignal
): Promise<RuntimeHostStatusResponse> {
  const existing = inFlightTeammateViewProbes.get(environment.id)
  if (existing) {
    return waitForPromiseWithSignal(existing, signal)
  }
  const run = (async (): Promise<RuntimeHostStatusResponse> => {
    const connection = getPreferredPairedRuntimeConnection(environment)
    const incarnation = getRuntimeEnvironmentCapabilityIncarnation(environment.id)
    const isCurrent = (): boolean =>
      getRuntimeEnvironmentCapabilityIncarnation(environment.id) === incarnation
    const evidence = captureRuntimeEnvironmentCapabilityEvidence(environment.id, connection)
    let response: RuntimeHostStatusResponse
    try {
      response = await (statusProbeRidesControl(
        connection,
        getRemoteRuntimeSharedControlDiagnostics(environment.id)?.state === 'ready',
        getAcceptedRuntimeEnvironmentCapabilityOutcome(environment.id, connection, null)?.kind ===
          'supported'
      )
        ? sendRemoteRuntimeSharedControlRequest<RuntimeStatus>(
            environment.id,
            connection,
            'status.get',
            undefined,
            timeoutMs
          )
        : sendRemoteRuntimeRequestOnSocket<RuntimeStatus>(
            connection,
            'status.get',
            undefined,
            timeoutMs,
            undefined,
            undefined,
            undefined,
            ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES,
            undefined,
            undefined
          ))
    } catch (error) {
      return runtimeHostStatusError(error)
    }
    if (!isCurrent()) {
      return runtimeEnvironmentChangedFailure(environment, 'status.get')
    }
    if (response.ok) {
      const capable =
        response.result.capabilities?.includes(REMOTE_RUNTIME_SHARED_CONTROL_CAPABILITY) ?? false
      if (capable) {
        noteRemoteRuntimeOneLinkHostCapabilities(
          environment.id,
          connection,
          response.result.capabilities
        )
      }
      const accepted = applyRuntimeEnvironmentCapabilityVerdict({
        evidence,
        verdict: capable ? 'capable' : 'absent',
        runtimeId: response._meta.runtimeId
      })
      if (accepted && !isRuntimeEnvironmentManuallyDisconnected(environment.id)) {
        recordRuntimeEnvironmentUsage(userDataPath, environment.id, {
          runtimeId: response._meta.runtimeId,
          pairedDeviceId: response.result.pairedDeviceId,
          pairingDeviceToken: pairedRuntimeConnectionToken(connection)
        })
      }
    }
    return response
  })()
  inFlightTeammateViewProbes.set(environment.id, run)
  void run.finally(() => {
    if (inFlightTeammateViewProbes.get(environment.id) === run) {
      inFlightTeammateViewProbes.delete(environment.id)
    }
  })
  return waitForPromiseWithSignal(run, signal)
}

export async function getRuntimeEnvironmentStatus(
  userDataPath: string,
  selector: string,
  timeoutMs?: number,
  options?: { observeOnly?: true; signal?: AbortSignal; reconnect?: true; force?: true },
  /** False for a caller pinned to this pairing revision, which a re-pair must fail instead. */
  followRepair = true
): Promise<RuntimeRpcResponse<RuntimeStatus>> {
  const environment = await resolveEnvironment(userDataPath, selector)
  if (isRuntimeEnvironmentManuallyDisconnected(environment.id)) {
    return {
      id: 'status.get',
      ok: false,
      error: {
        code: 'runtime_manually_disconnected',
        message: runtimeEnvironmentManualDisconnectReason(environment.id)
      }
    }
  }
  const incarnation = getRuntimeEnvironmentCapabilityIncarnation(environment.id)
  const response = isTeammateViewOwner(environment.id)
    ? await probeTeammateViewStatus(userDataPath, environment, timeoutMs, options?.signal)
    : await (
        await getRuntimeEnvironmentStatusOwner(userDataPath, environment.id)
      ).refresh({
        timeoutMs,
        ...options
      })
  // A retired request must not publish old status or borrow its replacement's diagnostics.
  if (getRuntimeEnvironmentCapabilityIncarnation(environment.id) !== incarnation) {
    // Follow one repair started by this probe; the successor owner verifies the new pairing.
    return followRepair && (await repairedSameServer(userDataPath, environment))
      ? getRuntimeEnvironmentStatus(userDataPath, environment.id, timeoutMs, options, false)
      : runtimeEnvironmentChangedFailure(environment, 'status.get')
  }
  return attachRemoteControlDiagnostics(
    withTailscaleHintForResponse(
      response,
      getPreferredPairedRuntimeConnection(environment).endpoint,
      environment
    ),
    environment.id
  )
}

/** Follow only SSH-managed repairs under the same pinned host key; other replacements remain changed. */
async function repairedSameServer(
  userDataPath: string,
  before: KnownRuntimeEnvironment
): Promise<boolean> {
  try {
    const after = await resolveEnvironment(userDataPath, before.id)
    return (
      (after.pairingRevision ?? after.createdAt) !== (before.pairingRevision ?? before.createdAt) &&
      getOrcadSshDeployment(before) !== undefined &&
      getOrcadSshDeployment(after) !== undefined &&
      getPreferredPairingOffer(after).publicKeyB64 === getPreferredPairingOffer(before).publicKeyB64
    )
  } catch {
    return false
  }
}
