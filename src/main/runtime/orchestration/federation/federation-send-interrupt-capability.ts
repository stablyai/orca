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
      return {
        ...response,
        result: { ...response.result, interrupt: INTERRUPT_UNAVAILABLE }
      }
    }
    return response
  }
  const cachedSupportsInterrupt = verifiedInterruptSupport.get(selector) === true

  if (verifiedRuntimeId && (!needsInterrupt || cachedSupportsInterrupt)) {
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

/** An error the paired server answered with, as opposed to a call that got no answer at all. */
export class RemoteServerAnswerError extends OrchestrationError {}

export function sendResult(response: RuntimeRpcResponse<unknown>): unknown {
  if (response.ok === false) {
    throw new RemoteServerAnswerError(
      response.error.code,
      response.error.message,
      response.error.data
    )
  }
  return response.result
}
