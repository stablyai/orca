import {
  getPreferredPairedRuntimeConnection,
  getOrcadSshDeployment,
  runtimePairingRepairRoute
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { runtimeEnvironmentConnectionPairingKey } from '../connections/runtime-environment-capability-evidence'
import { errorMessage } from '../../../../shared/errors/error-message'
import { isRuntimeRelayEndpoint } from '../../../../shared/remote-runtime/pairing/runtime-relay-endpoint'
import { resolveEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { managedOrcadRefusalNeedingUserCode } from '../../../managed-server/lifecycle/orcad-managed-tunnel-identity'
import {
  managedOrcadPairingFailureStands,
  recoverRefusedManagedOrcadPairing
} from '../../../managed-server/lifecycle/orcad-managed-tunnel'
import { withRuntimeEnvironmentStatusOwner } from '../connections/runtime-environment-request-connections'

/** Null leaves user-managed pairing recovery to the caller. */
export async function recoverRefusedManagedPairing(
  userDataPath: string,
  environmentId: string,
  recover: typeof recoverRefusedManagedOrcadPairing = recoverRefusedManagedOrcadPairing
): Promise<'built' | 'repaired' | null> {
  try {
    if (!getOrcadSshDeployment(await resolveEnvironment(userDataPath, environmentId))) {
      return null
    }
  } catch {
    return null
  }
  return recover(userDataPath, environmentId)
}

/** Null preserves ordinary reconnect; a promise owns the refused socket recovery. */
export async function handleManagedSharedControlRefusal(
  userDataPath: string,
  environmentId: string,
  refusedPairingKey: string | null = null,
  recover: typeof recoverRefusedManagedOrcadPairing = recoverRefusedManagedOrcadPairing,
  failureStands: typeof managedOrcadPairingFailureStands = managedOrcadPairingFailureStands
): Promise<'retry' | 'stop' | null> {
  const expected = await resolveEnvironment(userDataPath, environmentId).catch(() => null)
  if (
    expected &&
    (isRuntimeRelayEndpoint(getPreferredPairedRuntimeConnection(expected).endpoint) ||
      runtimePairingRepairRoute(expected) === 'access-link')
  ) {
    // The host refusing this device is not retried; a fresh access link or connect tries again.
    await reportAuthenticationRejected(
      userDataPath,
      environmentId,
      expected,
      'This server no longer accepts this computer. Pair it again.',
      'unauthorized',
      refusedPairingKey
    )
    return 'stop'
  }
  try {
    const outcome = await recoverRefusedManagedPairing(userDataPath, environmentId, recover)
    return outcome === null ? null : outcome === 'repaired' ? 'stop' : 'retry'
  } catch (error: unknown) {
    // A concurrent pairing has a successor owner this failure never judged.
    const code = managedOrcadRefusalNeedingUserCode(error)
    if (code && error instanceof Error && (await failureStands(userDataPath, environmentId))) {
      // Authentication refusal blocks retries until an explicit user connect.
      await reportAuthenticationRejected(
        userDataPath,
        environmentId,
        expected,
        error.message,
        code,
        refusedPairingKey
      )
      return 'stop'
    }
    // Lost contact or a foreign answer is not a verdict on the pairing.
    console.warn(
      '[runtime-environments] Could not re-pair the managed Quibo server:',
      errorMessage(error)
    )
    return 'retry'
  }
}

async function reportAuthenticationRejected(
  userDataPath: string,
  environmentId: string,
  expected: Awaited<ReturnType<typeof resolveEnvironment>> | null,
  message: string,
  code: string,
  refusedPairingKey: string | null
): Promise<void> {
  try {
    await withRuntimeEnvironmentStatusOwner(userDataPath, environmentId, (environment, owner) => {
      const currentKey = runtimeEnvironmentConnectionPairingKey(
        getPreferredPairedRuntimeConnection(environment)
      )
      // A late refusal from a socket of an earlier pairing must not block its replacement.
      if (
        expected &&
        (refusedPairingKey === null || refusedPairingKey === currentKey) &&
        (environment.pairingRevision ?? environment.createdAt) ===
          (expected.pairingRevision ?? expected.createdAt) &&
        currentKey ===
          runtimeEnvironmentConnectionPairingKey(getPreferredPairedRuntimeConnection(expected))
      ) {
        owner.authenticationRejected(message, code)
      }
    })
  } catch {
    // Removed while it re-paired: nothing is left to report on.
  }
}
