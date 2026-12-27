import { resolveEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  getOrcadSshDeployment,
  getPreferredPairedRuntimeConnection,
  getPreferredPairingOffer,
  canRecheckPairedRuntimeOnSend,
  isWslHostRuntimeEnvironment,
  type KnownRuntimeEnvironment
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { getRuntimeEnvironmentCapabilityIncarnation } from '../connections/runtime-environment-capability-evidence'
import { withRuntimeEnvironmentStatusOwner } from '../connections/runtime-environment-request-connections'
import {
  isRuntimeEnvironmentManuallyDisconnected,
  runtimeEnvironmentManualDisconnectReason
} from '../connectivity/runtime-environment-manual-disconnect'
import {
  runtimeEnvironmentChangedFailure,
  runtimeEnvironmentRevisionFailure
} from '../requests/runtime-environment-revision-guard'
import { attachRemoteControlDiagnostics } from './runtime-environment-status-diagnostics'
import { withTailscaleHintForResponse } from '../requests/runtime-environment-tailscale-response'
import {
  requireExactEnvironmentId,
  resolveExactEnvironment
} from '../catalog/runtime-environment-exact-id'

export async function getRuntimeEnvironmentStatus(
  userDataPath: string,
  selector: string,
  timeoutMs?: number,
  options?: {
    observeOnly?: true
    signal?: AbortSignal
    reconnect?: true
    force?: true
    directSendQueuedAt?: number
    expectedEnvironmentPairingRevision?: number
    /** Never a server merely named like `selector` (relayed calls). */
    exactId?: true
  },
  /** False for a caller pinned to this pairing revision, which a re-pair must fail instead. */
  followRepair = true
): Promise<RuntimeRpcResponse<RuntimeStatus>> {
  const environment = await resolveExactEnvironment(userDataPath, selector, options?.exactId)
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
  const response = await withRuntimeEnvironmentStatusOwner(
    userDataPath,
    environment.id,
    (pairing, owner) => {
      // The owner's own lookup may also have found a server by name since.
      requireExactEnvironmentId(pairing, environment.id, options?.exactId)
      // The pairing can change while resolving the owner.
      const failure = runtimeEnvironmentRevisionFailure(
        pairing,
        options?.expectedEnvironmentPairingRevision,
        'status.get'
      )
      if (failure) {
        return Promise.resolve(failure)
      }
      const freshDirectStatus =
        Number.isFinite(options?.directSendQueuedAt) && canRecheckPairedRuntimeOnSend(pairing)
      return owner.refresh({
        timeoutMs,
        ...options,
        force: freshDirectStatus ? 'send' : options?.force === true || undefined,
        reconnect:
          options?.reconnect && isWslHostRuntimeEnvironment(pairing) ? 'wsl' : options?.reconnect
      })
    }
  )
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
