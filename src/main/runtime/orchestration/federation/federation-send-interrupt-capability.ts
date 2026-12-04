import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { OrchestrationError } from '../orchestration-error'

function isInterruptSend(method: string, params: unknown): boolean {
  return (
    method === 'orchestration.send' &&
    typeof params === 'object' &&
    params !== null &&
    'interrupt' in params &&
    params.interrupt === true
  )
}

export function assertFederatedSendInterruptSupported(
  method: string,
  params: unknown,
  supportsSendInterrupt: boolean | undefined
): void {
  if (isInterruptSend(method, params) && supportsSendInterrupt !== true) {
    throw new OrchestrationError(
      'unsupported_capability',
      "The paired Orca server doesn't support orchestration send --interrupt yet. No effects were applied.",
      { effectsApplied: false }
    )
  }
}

/** Pins a mutation to the incarnation that proved the contract, re-verifying on restart or downgrade.
 *  Never caches a missing `--interrupt` capability across a paired-server upgrade. */
export async function sendOnVerifiedFederationRuntime(args: {
  selector: string
  method: string
  params: unknown
  verifiedRuntimeIds: Map<string, string>
  verifiedInterruptSupport: Map<string, boolean>
  send: (expectedRuntimeId: string) => Promise<RuntimeRpcResponse<unknown>>
  verify: () => Promise<{ runtimeId: string; supportsSendInterrupt: boolean }>
}): Promise<RuntimeRpcResponse<unknown>> {
  const { selector, method, params, verifiedRuntimeIds, verifiedInterruptSupport, send, verify } =
    args
  const verifiedRuntimeId = verifiedRuntimeIds.get(selector)
  const needsInterrupt = isInterruptSend(method, params)
  const cachedSupportsInterrupt = verifiedInterruptSupport.get(selector) === true

  if (verifiedRuntimeId && (!needsInterrupt || cachedSupportsInterrupt)) {
    const response = await send(verifiedRuntimeId)
    if (response.ok || response.error.code !== 'runtime_environment_changed') {
      return response
    }
    verifiedRuntimeIds.delete(selector)
    verifiedInterruptSupport.delete(selector)
  }

  const verified = await verify()
  assertFederatedSendInterruptSupported(method, params, verified.supportsSendInterrupt)
  const response = await send(verified.runtimeId)
  if (!response.ok && response.error.code === 'runtime_environment_changed') {
    verifiedRuntimeIds.delete(selector)
    verifiedInterruptSupport.delete(selector)
    const rechecked = await verify()
    assertFederatedSendInterruptSupported(method, params, rechecked.supportsSendInterrupt)
    return send(rechecked.runtimeId)
  }
  return response
}
