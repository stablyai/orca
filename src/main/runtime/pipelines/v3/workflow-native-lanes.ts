import { isRetiredWorkflowRun, type WorkflowEngineEnvironment } from './workflow-native-run-binding'
import { isWorkflowModelRun } from './workflow-model-plan'
import { projectAcceptedWorkflowModel } from './workflow-model-response'

export async function statusNativeWorkflow(
  runtime: WorkflowEngineEnvironment,
  projectId: string,
  runId: string
) {
  const run = await runtime.store.getV2(runId)
  if (run.workspace.projectId !== projectId) {
    throw new Error('pipeline_not_found')
  }
  if (isRetiredWorkflowRun(runId)) {
    throw new Error('pipeline_check_stage_retired')
  }
  if (!isWorkflowModelRun(runId)) {
    throw new Error('pipeline_not_found')
  }
  await runtime.assertWorkspace(run.workspace)
  return {
    runId,
    state: run.state,
    revision: run.revision,
    ...(run.waitReason ? { waitReason: run.waitReason } : {}),
    ...(run.reason ? { reason: run.reason } : {}),
    ...(await projectAcceptedWorkflowModel(runtime.templates, run))
  }
}
