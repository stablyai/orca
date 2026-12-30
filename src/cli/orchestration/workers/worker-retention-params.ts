import type { RuntimeClient } from '../../runtime/client'
import { ORCHESTRATION_WORKER_RETENTION_SOURCE_RUNTIME_CAPABILITY } from '#shared/orchestration/orchestration-runtime-capabilities'

// Older hosts strictly reject extra workerRetain fields. The keep itself must still work.
export async function retentionParams(
  client: RuntimeClient,
  dispatch: string,
  keepOpenSource: 'default' | 'explicit'
) {
  const { capabilities } = await client.ensureOrchestrationContractCompatible()
  return capabilities.includes(ORCHESTRATION_WORKER_RETENTION_SOURCE_RUNTIME_CAPABILITY)
    ? { dispatch, keepOpenSource }
    : { dispatch }
}
