import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { UnsentRequestError } from './unsent-request-error'

/**
 * A request that needs a capability goes only to the incarnation a fresh status read showed with it
 * (`verify`), never to a cached one. A host that restarts between the read and the send refuses it
 * before any handler runs; its new incarnation is then read afresh once, and gets the request only
 * if it advertises the capability too (`verify` refuses otherwise). Nothing is sent to an older one.
 */
export async function sendOnCapableRuntime(
  send: (expectedRuntimeId: string) => Promise<RuntimeRpcResponse<unknown>>,
  verify: () => Promise<string>
): Promise<RuntimeRpcResponse<unknown>> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await send(await verify())
    if (response.ok || response.error.code !== 'runtime_environment_changed') {
      return response
    }
  }
  // Unsent: a caller's earlier attempt under the same request key keeps its own outcome.
  throw new UnsentRequestError(
    'runtime_environment_changed',
    'The server restarted twice before this request reached it, so nothing was sent. Retry once it is up. No effects were applied.',
    { effectsApplied: false }
  )
}

/** The fresh status read's half: the incarnation must advertise what the request needs. */
export function refuseMissingRequiredCapability(
  status: RuntimeStatus,
  required: string | undefined
): void {
  if (required && !status.capabilities?.includes(required)) {
    throw new UnsentRequestError(
      'incompatible_runtime',
      `The connected worker server does not support ${required} now; it may have restarted on an older Orca. No effects were applied.`,
      { effectsApplied: false, capability: required }
    )
  }
}
