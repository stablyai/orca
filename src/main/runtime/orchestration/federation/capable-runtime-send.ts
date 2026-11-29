import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { OrchestrationError } from '../orchestration-error'

/**
 * A request that needs a capability goes only to the incarnation a fresh status read showed with it
 * (`verify`), never to a cached or re-verified one: a host that restarted older between the read
 * and the send refuses it before any handler runs, so nothing is sent.
 */
export async function sendOnCapableRuntime(
  send: (expectedRuntimeId: string) => Promise<RuntimeRpcResponse<unknown>>,
  verify: () => Promise<string>
): Promise<RuntimeRpcResponse<unknown>> {
  const response = await send(await verify())
  if (response.ok === false && response.error.code === 'runtime_environment_changed') {
    throw new OrchestrationError(
      'runtime_environment_changed',
      'The server restarted before this request reached it, so nothing was sent. Check that it still supports the request, then retry. No effects were applied.',
      { effectsApplied: false }
    )
  }
  return response
}

/** The fresh status read's half: the incarnation must advertise what the request needs. */
export function refuseMissingRequiredCapability(
  status: RuntimeStatus,
  required: string | undefined
): void {
  if (required && !status.capabilities?.includes(required)) {
    throw new OrchestrationError(
      'incompatible_runtime',
      `The connected worker server does not support ${required} now; it may have restarted on an older Orca. No effects were applied.`,
      { effectsApplied: false, capability: required }
    )
  }
}
