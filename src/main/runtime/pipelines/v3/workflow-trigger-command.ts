import {
  decodePipelineJson,
  digestPipelineJson
} from '../../../../shared/pipelines/v3/canonical-json'
import type { PipelineV3TriggerTarget } from '../../../../shared/pipelines/pipeline-trigger-contract'
import {
  assertWorkflowInput,
  bindWorkflowValues
} from '../../../../shared/pipelines/v3/workflow-bindings'
import { WorkflowContractUnsupported } from '../../../../shared/pipelines/v3/workflow-contract'
import type { Repo } from '../../../../shared/repository/repo-types'
import { resolveLocalWorktreeBaseRef } from '../../../git/worktrees/creation/worktree-base-ref-probe'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { pipelineCommit } from '../pipeline-evidence'
import { PipelineTriggerDenied, type PipelineTriggerAuthority } from '../pipeline-trigger-admission'
import type { PipelineStorePort } from '../pipeline-store-port'
import { workflowCommandStages } from '../../../../shared/pipelines/v3/workflow-command-profile'
import { previewWorkspaceCommand, supportsWorkspaceCommandHost } from './workflow-command-process'
import {
  startWorkflowOperation,
  validateWorkflowOperationBinding
} from './workflow-operation-admission'
import { workflowStartDigest, workflowStartIdentity } from './workflow-native-run-binding'

function releasePin({ definition }: PipelineV3TriggerTarget) {
  const { digest, ...key } = definition
  return { key, digest }
}

export async function preflightWorkflowTrigger(
  store: Pick<PipelineStorePort, 'templatesV3'>,
  target: PipelineV3TriggerTarget
) {
  if (!supportsWorkspaceCommandHost()) {
    throw new PipelineTriggerDenied('unsupported_host')
  }
  const envelope = await store.templatesV3.resolve(releasePin(target))
  const { plan } = envelope.body
  let lowered
  try {
    lowered = workflowCommandStages(envelope.body, 'admission')
  } catch (error) {
    if (error instanceof WorkflowContractUnsupported) {
      throw new PipelineTriggerDenied('unsupported_workflow')
    }
    throw error
  }
  const { model, operation, command } = lowered
  if (model) {
    throw new PipelineTriggerDenied('unsupported_workflow')
  }
  try {
    const values = assertWorkflowInput(plan, decodePipelineJson(target.inputs.jsonText))
    bindWorkflowValues(plan, operation.inputs, operation.inputSchema, values)
  } catch {
    throw new PipelineTriggerDenied('invalid_inputs')
  }
  await previewWorkspaceCommand(command.definition).catch(() => {
    throw new PipelineTriggerDenied('unsupported_host')
  })
}

export async function startWorkflowTrigger(
  runtime: OrcaRuntimeService,
  repo: Repo,
  target: PipelineV3TriggerTarget,
  admissionId: string,
  authorize: PipelineTriggerAuthority
) {
  const service = runtime.pipelineRuntime
  const { store } = service
  await preflightWorkflowTrigger(store, target)
  const commit = await pipelineCommit(repo.path).catch(() => {
    throw new PipelineTriggerDenied('unsupported_host')
  })
  if ((await resolveLocalWorktreeBaseRef(repo.path, commit)) !== commit) {
    throw new PipelineTriggerDenied('unsupported_host')
  }
  const assertAuthority = () => {
    const denied = authorize()
    if (denied) {
      throw new PipelineTriggerDenied(denied)
    }
  }
  assertAuthority()
  const name = `workflow-${admissionId.slice('trigger:'.length)}`
  const { worktree } = await runtime.createManagedWorktree({
    repoSelector: { selector: `id:${repo.id}`, hostId: 'local' },
    name,
    creationId: admissionId,
    branchNameOverride: name,
    branchIntent: 'create-exact',
    baseBranch: commit,
    setupDecision: 'skip',
    runHooks: false,
    refreshLocalBaseRefOnWorktreeCreate: false,
    suppressDefaultTabs: true,
    // The caller owns startup, as it does for native pipeline worktree creation.
    promisedAgentChat: true,
    activate: false,
    navigation: 'caller',
    assertResolvedCreate: (resolved) => {
      assertAuthority()
      if (
        resolved.name !== name ||
        resolved.branchNameOverride !== name ||
        resolved.baseBranch !== commit
      ) {
        throw new PipelineTriggerDenied('unsupported_host')
      }
    }
  })
  if (!worktree || worktree.pipeline || worktree.branch !== `refs/heads/${name}`) {
    throw new PipelineTriggerDenied('unsupported_host')
  }
  assertAuthority()
  const result = await startWorkflowOperation(
    service.workflowOperationsV3,
    { pin: releasePin(target), jsonText: target.inputs.jsonText, requestId: admissionId },
    worktree,
    (admission) => {
      assertAuthority()
      if (admission.baseCommit !== commit) {
        throw new PipelineTriggerDenied('unsupported_host')
      }
    }
  )
  return result.runId
}

export async function lookupWorkflowTrigger(
  runtime: OrcaRuntimeService,
  target: PipelineV3TriggerTarget,
  runId: string,
  admissionId: string
) {
  const service = runtime.pipelineRuntime
  const { store } = service
  if (!(await store.hasV2(runId))) {
    return false
  }
  const run = await store.getV2(runId)
  const pin = releasePin(target)
  if (run.workspace.projectId !== pin.key.projectId || run.workspace.hostId !== 'local') {
    return false
  }
  try {
    await service.assertWorkspace(run.workspace)
    const { binding, envelope } = await validateWorkflowOperationBinding(store.templatesV3, run)
    const record = await store.templatesV3.engineRun(runId)
    const inputs = assertWorkflowInput(
      envelope.body.plan,
      decodePipelineJson(target.inputs.jsonText)
    )
    return (
      binding.admission.requestId ===
        `workflow-operation:${workflowStartIdentity(pin.key.projectId, admissionId)}` &&
      binding.admission.baseCommit === run.baseCommit &&
      binding.admission.sourceRevision === run.sourceRevision &&
      binding.digest === pin.digest &&
      digestPipelineJson(binding.runInput) === digestPipelineJson(inputs) &&
      record?.requestDigest === workflowStartDigest(run.workspace, pin, inputs)
    )
  } catch {
    return false
  }
}
