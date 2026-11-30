import { ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY } from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import { orchestrationMigrationData } from '../../../../shared/orchestration/orchestration-rpc-contract'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type {
  OrchestrationEnvironmentCallOptions,
  OrchestrationEnvironmentTransport
} from './environment-transport'
import { UnsentRequestError } from './unsent-request-error'

type VerifiedSend = (expectedRuntimeId: string) => Promise<RuntimeRpcResponse<unknown>>

/** Pins a mutation to the incarnation that proved the contract, so a restarted host refuses it before any effect. */
export async function sendOnContractVerifiedRuntime(
  contractVerifiedRuntimeIds: Map<string, string>,
  transport: OrchestrationEnvironmentTransport,
  selector: string,
  send: VerifiedSend,
  timeoutMs: number | undefined,
  internal: OrchestrationEnvironmentCallOptions | undefined
): Promise<RuntimeRpcResponse<unknown>> {
  const verifiedRuntimeId = contractVerifiedRuntimeIds.get(selector)
  if (verifiedRuntimeId) {
    const response = await send(verifiedRuntimeId)
    if (response.ok || response.error.code !== 'runtime_environment_changed') {
      return response
    }
    contractVerifiedRuntimeIds.delete(selector)
  }
  return send(
    await verifyWorkerServerContract(
      contractVerifiedRuntimeIds,
      transport,
      selector,
      timeoutMs,
      internal
    )
  )
}

/** Pins a capability-gated request to a fresh status read; retries once if the host restarts before send. */
export async function sendOnCapableRuntime(
  contractVerifiedRuntimeIds: Map<string, string>,
  transport: OrchestrationEnvironmentTransport,
  selector: string,
  send: VerifiedSend,
  timeoutMs: number | undefined,
  internal: OrchestrationEnvironmentCallOptions
): Promise<RuntimeRpcResponse<unknown>> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const runtimeId = await verifyWorkerServerContract(
      contractVerifiedRuntimeIds,
      transport,
      selector,
      timeoutMs,
      internal
    )
    const response = await send(runtimeId)
    if (response.ok || response.error.code !== 'runtime_environment_changed') {
      return response
    }
  }
  throw new UnsentRequestError(
    'runtime_environment_changed',
    'The server restarted twice before this request reached it, so nothing was sent. Retry once it is up. No effects were applied.',
    { effectsApplied: false }
  )
}

/** Proves the current orchestration contract and returns the incarnation that proved it. */
async function verifyWorkerServerContract(
  contractVerifiedRuntimeIds: Map<string, string>,
  transport: OrchestrationEnvironmentTransport,
  selector: string,
  timeoutMs: number | undefined,
  internal: OrchestrationEnvironmentCallOptions | undefined
): Promise<string> {
  const statusResponse = await transport.call(
    selector,
    'status.get',
    undefined,
    timeoutMs,
    undefined,
    internal?.expectedEnvironmentPairingRevision
  )
  if (statusResponse.ok === false) {
    throw new UnsentRequestError(
      statusResponse.error.code,
      statusResponse.error.message,
      statusResponse.error.data
    )
  }
  const status = readCapabilities(statusResponse.result)
  if (!status?.includes(ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY)) {
    throw new UnsentRequestError(
      'orchestration_migration_required',
      'The connected worker server does not support the current orchestration contract. No effects were applied.',
      orchestrationMigrationData('runtime_capability_missing')
    )
  }
  if (internal?.requiredCapability && !status.includes(internal.requiredCapability)) {
    throw new UnsentRequestError(
      'incompatible_runtime',
      `The connected worker server does not support ${internal.requiredCapability} now; it may have restarted on an older Orca. No effects were applied.`,
      { effectsApplied: false, capability: internal.requiredCapability }
    )
  }
  contractVerifiedRuntimeIds.set(selector, statusResponse._meta.runtimeId)
  return statusResponse._meta.runtimeId
}

function readCapabilities(result: unknown): string[] | undefined {
  if (!result || typeof result !== 'object' || !('capabilities' in result)) {
    return undefined
  }
  return Array.isArray(result.capabilities)
    ? result.capabilities.filter((item): item is string => typeof item === 'string')
    : undefined
}
