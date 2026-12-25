import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_REPLAY_ONLY_RETRY_RUNTIME_CAPABILITY,
  ORCHESTRATION_BEST_EFFORT_SEND_INTERRUPT_RUNTIME_CAPABILITY
} from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import { orchestrationMigrationData } from '../../../../shared/orchestration/orchestration-rpc-contract'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { UnsentRequestError } from './unsent-request-error'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { INTERRUPT_UNAVAILABLE } from '../../../../shared/rpc-contract/orchestration/orchestration-params'
import { OrchestrationError } from '../orchestration-error'

function isInterruptSend(method: string, params: unknown): params is { interrupt: true } {
  return (
    method === 'orchestration.send' &&
    typeof params === 'object' &&
    params !== null &&
    'interrupt' in params &&
    params.interrupt === true
  )
}

/** Pins a mutation to the incarnation that proved the contract, re-verifying on restart or downgrade.
 *  Never caches a missing `--interrupt` capability across a paired-server upgrade. */
export async function sendOnVerifiedFederationRuntime(args: {
  selector: string
  method: string
  params: unknown
  // A cached runtime may not have proved replay-only support.
  requireFreshVerification?: boolean
  verifiedRuntimeIds: Map<string, string>
  verifiedInterruptSupport: Map<string, boolean>
  send: (expectedRuntimeId: string, params: unknown) => Promise<RuntimeRpcResponse<unknown>>
  verify: () => Promise<{ runtimeId: string; supportsSendInterrupt: boolean }>
}): Promise<RuntimeRpcResponse<unknown>> {
  const { selector, method, params, verifiedRuntimeIds, verifiedInterruptSupport, send, verify } =
    args
  const verifiedRuntimeId = verifiedRuntimeIds.get(selector)
  const needsInterrupt = isInterruptSend(method, params)
  const sendVerified = async (runtimeId: string, supportsInterrupt: boolean) => {
    if (!needsInterrupt || supportsInterrupt) {
      return send(runtimeId, params)
    }
    const { interrupt: _interrupt, ...plainSend } = params
    const response = await send(runtimeId, plainSend)
    if (response.ok && typeof response.result === 'object' && response.result !== null) {
      return { ...response, result: { ...response.result, interrupt: INTERRUPT_UNAVAILABLE } }
    }
    return response
  }
  const cachedSupportsInterrupt = verifiedInterruptSupport.get(selector) === true

  if (
    !args.requireFreshVerification &&
    verifiedRuntimeId &&
    (!needsInterrupt || cachedSupportsInterrupt)
  ) {
    const response = await send(verifiedRuntimeId, params)
    if (response.ok || response.error.code !== 'runtime_environment_changed') {
      return response
    }
    verifiedRuntimeIds.delete(selector)
    verifiedInterruptSupport.delete(selector)
  }

  const verified = await verify()
  const response = await sendVerified(verified.runtimeId, verified.supportsSendInterrupt)
  if (!response.ok && response.error.code === 'runtime_environment_changed') {
    verifiedRuntimeIds.delete(selector)
    verifiedInterruptSupport.delete(selector)
    const rechecked = await verify()
    return sendVerified(rechecked.runtimeId, rechecked.supportsSendInterrupt)
  }
  return response
}

export function sendResult(response: RuntimeRpcResponse<unknown>): unknown {
  if (response.ok === false) {
    throw new OrchestrationError(response.error.code, response.error.message, response.error.data)
  }
  return response.result
}

export function verifiedFederationCapabilities(
  statusResponse: RuntimeRpcResponse<unknown>,
  replayOnly: boolean
) {
  if (statusResponse.ok === false) {
    throw new UnsentRequestError(
      statusResponse.error.code,
      statusResponse.error.message,
      statusResponse.error.data
    )
  }
  const status = statusResponse.result as RuntimeStatus
  if (
    !status.capabilities?.includes(ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY) ||
    (replayOnly &&
      !status.capabilities.includes(ORCHESTRATION_REPLAY_ONLY_RETRY_RUNTIME_CAPABILITY))
  ) {
    throw new OrchestrationError(
      'orchestration_migration_required',
      'The connected worker server does not support the current orchestration contract. No effects were applied.',
      orchestrationMigrationData('runtime_capability_missing')
    )
  }
  const runtimeId = statusResponse._meta.runtimeId
  const supportsSendInterrupt =
    status.capabilities?.includes(ORCHESTRATION_BEST_EFFORT_SEND_INTERRUPT_RUNTIME_CAPABILITY) ===
    true
  return { runtimeId, supportsSendInterrupt }
}
