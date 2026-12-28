import {
  getPreferredPairedRuntimeConnection,
  type KnownRuntimeEnvironment
} from '#shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { getAcceptedRuntimeEnvironmentCapabilityOutcome } from '../connections/runtime-environment-capability-evidence'

export function runtimeEnvironmentRevisionFailure(
  environment: KnownRuntimeEnvironment,
  expectedPairingRevision: number | undefined,
  method: string,
  expectedRuntimeId?: string
): RuntimeRpcResponse<never> | null {
  const pairingChanged =
    expectedPairingRevision !== undefined &&
    (environment.pairingRevision ?? environment.createdAt) !== expectedPairingRevision
  const runtimeChanged =
    expectedRuntimeId !== undefined && environment.runtimeId !== expectedRuntimeId
  if (!pairingChanged && !runtimeChanged) {
    return null
  }
  return runtimeEnvironmentChangedFailure(environment, method, pairingChanged)
}

/**
 * For a request that proves its runtime on its own socket: the saved id is last-used bookkeeping
 * that can lag a restart, so this pairing's verified status may name the expected runtime instead.
 */
export function socketProvenRevisionFailure(
  environment: KnownRuntimeEnvironment,
  expectedPairingRevision: number | undefined,
  method: string,
  expectedRuntimeId: string | undefined
): RuntimeRpcResponse<never> | null {
  const verified =
    expectedRuntimeId !== undefined &&
    getAcceptedRuntimeEnvironmentCapabilityOutcome(
      environment.id,
      getPreferredPairedRuntimeConnection(environment),
      expectedRuntimeId
    ) !== null
  return runtimeEnvironmentRevisionFailure(
    environment,
    expectedPairingRevision,
    method,
    verified ? undefined : expectedRuntimeId
  )
}

export function runtimeEnvironmentChangedFailure(
  environment: Pick<KnownRuntimeEnvironment, 'runtimeId'>,
  method: string,
  pairingChanged = false
): RuntimeRpcResponse<never> {
  return {
    id: method,
    ok: false,
    error: {
      code: 'runtime_environment_changed',
      message: pairingChanged
        ? 'Runtime environment pairing changed; refresh and try again'
        : 'Runtime environment identity changed; refresh and try again'
    },
    _meta: { runtimeId: environment.runtimeId }
  }
}
