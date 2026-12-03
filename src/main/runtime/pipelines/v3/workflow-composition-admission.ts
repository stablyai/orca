import { PipelineV2Admission } from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import { digestPipelineJson } from '../../../../shared/pipelines/v3/canonical-json'
import { bindWorkflowValues } from '../../../../shared/pipelines/v3/workflow-bindings'
import { pipelineCommit } from '../pipeline-evidence'
import type { PipelineV2LaunchEnvironment } from '../v2/pipeline-v2-launch'
import { previewWorkspaceCommand, workspaceCommandTarget } from './workflow-command-process'
import { lowerWorkflowComposition } from './workflow-composition-plan'
import { resolveWorkflowModelExecutor } from './workflow-model-runtime'
import {
  prepareWorkflowEngineBinding,
  prepareWorkflowStart,
  type WorkflowEngineEnvironment,
  type WorkflowRunWorkspace,
  type WorkflowStartInput
} from './workflow-native-run-binding'

export async function startWorkflowComposition(
  runtime: WorkflowEngineEnvironment,
  launch: () => PipelineV2LaunchEnvironment,
  input: WorkflowStartInput,
  worktree: WorkflowRunWorkspace & { projectId?: string }
) {
  const { envelope, workspace, values, identity, requestDigest } = await prepareWorkflowStart(
    runtime,
    input,
    worktree
  )
  const { definition, commands, models, entry, groups } = lowerWorkflowComposition(
    envelope,
    'admission'
  )
  const bound = bindWorkflowValues(envelope.body.plan, entry.inputs, entry.inputSchema, values)
  const id = `v3g:${identity.slice(0, 48)}`
  const binding = await prepareWorkflowEngineBinding(
    runtime.templates,
    id,
    requestDigest,
    async () => {
      const commandTarget = await workspaceCommandTarget(workspace)
      const sourceRevision = await runtime.sourceRevision(workspace)
      for (const { command } of commands) {
        await previewWorkspaceCommand(command.definition, workspace.path)
      }
      const effectiveExecutors = Object.fromEntries(
        await Promise.all(
          models.map(
            async (stage) =>
              [stage.id, await resolveWorkflowModelExecutor(launch(), stage, workspace)] as const
          )
        )
      )
      const admission = PipelineV2Admission.parse({
        id,
        requestId: `workflow:${identity}`,
        workspace,
        definition,
        task: envelope.body.key.id,
        waitForSetup: false,
        effectiveExecutors,
        checkSnapshot: [],
        sourceRevision,
        baseCommit: await pipelineCommit(workspace.path)
      })
      return {
        ...input.pin,
        outputs: {},
        bindingEvidence: { inputs: bound.evidence, outputs: [] },
        admission,
        model: {
          runInput: values,
          boundInputDigest: digestPipelineJson(bound.values),
          mixedRegistryDigest: envelope.digest,
          commandTarget,
          ...(groups.length > 0 && { parallelProjectId: worktree.projectId ?? worktree.repoId })
        }
      }
    }
  )
  const run = await runtime.store.createV2(binding.admission)
  runtime.wake()
  return {
    runId: id,
    state: run.state,
    revision: run.revision,
    key: binding.key,
    digest: binding.digest
  }
}
