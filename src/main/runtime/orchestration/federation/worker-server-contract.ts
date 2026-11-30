import { ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY } from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import { orchestrationMigrationData } from '../../../../shared/orchestration/orchestration-rpc-contract'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  supportsWorkerInterrupt,
  WORKER_INTERRUPT_UNSUPPORTED
} from '../../../../shared/orchestration/workers/worker-interrupt-send'
import type { OrchestrationEnvironmentCallOptions, OrchestrationEnvironmentTransport } from './environment-transport'
import { OrchestrationError } from '../orchestration-error'
import { UnsentRequestError } from './unsent-request-error'

/** Proves the current orchestration contract and returns the incarnation that proved it. */
export async function readWorkerServerContract(
  transport: OrchestrationEnvironmentTransport,
  selector: string,
  timeoutMs: number | undefined,
  internal: OrchestrationEnvironmentCallOptions | undefined,
  requireWorkerInterrupt = false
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
  const status = statusResponse.result as RuntimeStatus
  if (!status.capabilities?.includes(ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY)) {
    throw new OrchestrationError(
      'orchestration_migration_required',
      'The connected worker server does not support the current orchestration contract. No effects were applied.',
      orchestrationMigrationData('runtime_capability_missing')
    )
  }
  if (requireWorkerInterrupt && !supportsWorkerInterrupt(status)) {
    throw new UnsentRequestError('unsupported_capability', WORKER_INTERRUPT_UNSUPPORTED)
  }
  return statusResponse._meta.runtimeId
}

