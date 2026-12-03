import type { WorkflowEnvelope } from '../../../../shared/pipelines/v3/workflow-contract'
import { WorkflowContractUnsupported } from '../../../../shared/pipelines/v3/workflow-contract'
import type { lowerWorkflowMixed } from './workflow-mixed-plan'
import { prepareOperationProcess } from './pipeline-operation-process'
import { workflowOperationHost } from './workflow-operation-host'

export async function prepareMixedWorkflowEffects(
  rawHostConfig: string | undefined,
  { key, pins }: WorkflowEnvelope['body'],
  { operation }: ReturnType<typeof lowerWorkflowMixed>
) {
  const host = workflowOperationHost(rawHostConfig)
  const installed = host.resolve(key.projectId, pins.operations[operation.id], 'admission')
  const prepared = await prepareOperationProcess(installed).catch(() => undefined)
  if (!prepared) {
    throw new WorkflowContractUnsupported('operation.interpreter@1', 'admission')
  }
  await prepared.dispose()
  return { mixedRegistryDigest: host.snapshot.digest }
}
