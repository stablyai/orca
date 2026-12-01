import { ORCHESTRATION_SEND_INTERRUPT_RUNTIME_CAPABILITY } from '../../../../shared/orchestration/orchestration-runtime-capabilities'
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
  capabilities: ReadonlySet<string> | undefined
): void {
  if (
    isInterruptSend(method, params) &&
    !capabilities?.has(ORCHESTRATION_SEND_INTERRUPT_RUNTIME_CAPABILITY)
  ) {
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
  verifiedCapabilities: Map<string, ReadonlySet<string>>
  send: (expectedRuntimeId: string) => Promise<RuntimeRpcResponse<unknown>>
  verify: () => Promise<string>
}): Promise<RuntimeRpcResponse<unknown>> {
  const { selector, method, params, verifiedRuntimeIds, verifiedCapabilities, send, verify } = args
  const verifiedRuntimeId = verifiedRuntimeIds.get(selector)
  const needsInterrupt = isInterruptSend(method, params)
  const cachedSupportsInterrupt = verifiedCapabilities
    .get(selector)
    ?.has(ORCHESTRATION_SEND_INTERRUPT_RUNTIME_CAPABILITY)

  if (verifiedRuntimeId && (!needsInterrupt || cachedSupportsInterrupt)) {
    const response = await send(verifiedRuntimeId)
    if (response.ok || response.error.code !== 'runtime_environment_changed') {
      return response
    }
    verifiedRuntimeIds.delete(selector)
    verifiedCapabilities.delete(selector)
  }

  const verified = await verify()
  assertFederatedSendInterruptSupported(method, params, verifiedCapabilities.get(selector))
  return send(verified)
}
