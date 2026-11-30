import { resolveEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  getOrcadSshDeployment,
  getPreferredPairedRuntimeConnection,
  getPreferredPairingOffer,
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

export type RuntimeEnvironmentPassiveStatusArgs = {
  selector: string
  timeoutMs?: number
  observeOnly?: true
  force?: true
  expectedEnvironmentPairingRevision?: number
}

export function getPassiveRuntimeEnvironmentStatus(
  userDataPath: string,
  environmentId: string,
  args: RuntimeEnvironmentPassiveStatusArgs
): Promise<RuntimeRpcResponse<RuntimeStatus>> {
  const { timeoutMs, observeOnly, force, expectedEnvironmentPairingRevision } = args
  return getRuntimeEnvironmentStatus(userDataPath, environmentId, timeoutMs, {
    observeOnly,
    force,
    expectedEnvironmentPairingRevision
  })
}

export async function getRuntimeEnvironmentStatus(
  userDataPath: string,
  selector: string,
  timeoutMs?: number,
  options?: {
    observeOnly?: true
    signal?: AbortSignal
    reconnect?: true
    force?: true
    /** Fails instead of following a re-pair once the pairing is no longer this revision. */
    expectedEnvironmentPairingRevision?: number
  },
  /** False on a follow-up probe so a single status call follows at most one repair. */
  followRepair = true
): Promise<RuntimeRpcResponse<RuntimeStatus>> {
  const expectedPairingRevision = options?.expectedEnvironmentPairingRevision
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
  const admissionChanged = runtimeEnvironmentRevisionFailure(
    environment,
    expectedPairingRevision,
    'status.get'
  )
  if (admissionChanged) {
    return admissionChanged
  }
  const ownerSelection = await withRuntimeEnvironmentStatusOwner(
    userDataPath,
    environment.id,
    (ownerEnvironment, owner) => {
      const changed = runtimeEnvironmentRevisionFailure(
        ownerEnvironment,
        expectedPairingRevision,
        'status.get'
      )
      if (changed) {
        return { kind: 'changed' as const, response: changed }
      }
      return {
        kind: 'selected' as const,
        environment: ownerEnvironment,
        owner,
        incarnation: getRuntimeEnvironmentCapabilityIncarnation(ownerEnvironment.id)
      }
    }
  )
  if (ownerSelection.kind === 'changed') {
    return ownerSelection.response
  }
  const { environment: selectedEnvironment, owner, incarnation } = ownerSelection
  const { expectedEnvironmentPairingRevision: _expectedPairingRevision, ...refreshOptions } =
    options ?? {}
  const response = await owner.refresh({
    timeoutMs,
    ...refreshOptions
  })
  // A retired request must not publish old status or borrow its replacement's diagnostics.
  if (
    getRuntimeEnvironmentCapabilityIncarnation(selectedEnvironment.id) !== incarnation ||
    owner.read().retired
  ) {
    // Follow one repair started by this probe; a pinned read fails rather than follow a re-pair.
    return expectedPairingRevision === undefined &&
      followRepair &&
      (await repairedSameServer(userDataPath, selectedEnvironment))
      ? getRuntimeEnvironmentStatus(userDataPath, selectedEnvironment.id, timeoutMs, options, false)
      : runtimeEnvironmentChangedFailure(
          selectedEnvironment,
          'status.get',
          expectedPairingRevision !== undefined
        )
  }
  return attachRemoteControlDiagnostics(
    withTailscaleHintForResponse(
      response,
      getPreferredPairedRuntimeConnection(selectedEnvironment).endpoint,
      selectedEnvironment
    ),
    selectedEnvironment.id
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
