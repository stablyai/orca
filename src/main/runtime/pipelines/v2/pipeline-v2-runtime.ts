import { bindWorkflowValues } from '../../../../shared/pipelines/v3/workflow-bindings'
import { isWorkflowCompositionRun } from '../../../../shared/pipelines/v3/workflow-command-profile'
import { validateWorkflowOperationBinding } from '../v3/workflow-operation-admission'
import { readWorkflowCompositionEvidence } from '../v3/workflow-composition-evidence'
import type { PipelineRuntime } from '../pipeline-runtime'
import type { PipelineStorePort } from '../pipeline-store-port'
import type { PipelineV2Run } from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { pipelineSourceRevision, pipelineReviewCommit } from '../pipeline-evidence'
import { pipelineV2WorkerPorts } from './pipeline-v2-worker-adapter'
import type { PipelineV2Ports } from './pipeline-v2-execution'
import {
  registerPipelineV2InputObserver,
  type PipelineV2InputOwner
} from './pipeline-v2-input-events'
import { getPtyIdForPaneKey } from '../../../ipc/pty/pane/key-state'
import { observePipelineV2RawInput } from './pipeline-v2-session-input'
import { assertPipelineV2FreshTerminal } from './pipeline-v2-fresh-terminal'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { pipelineV2ResponsePorts } from './pipeline-v2-response-ports'
import { runPipelineV2Checks } from './pipeline-v2-check-runner'
import { isPipelineStoreOutcomeUnknown } from './pipeline-v2-check-write'
import { isWorkflowModelRun, workflowModelPrompt } from '../v3/workflow-model-plan'
import {
  assertWorkflowModelExecutorAvailable,
  readWorkflowModelRun
} from '../v3/workflow-model-runtime'
import { pipelineV2LaunchEnvironment } from './pipeline-v2-native-launch'
import { isWebFixtureRunId } from '../v3/pipeline-web-fixture-run'
import {
  acceptedWorkflowModelEvidence,
  acceptedWorkflowModelVisit
} from '../v3/workflow-model-response'

export function pipelineV2RuntimePorts(
  runtime: OrcaRuntimeService,
  assertWorkspace: PipelineRuntime['assertWorkspace'],
  store: PipelineStorePort
): PipelineV2Ports {
  const definitionEnabled = async (run: PipelineV2Run) => {
    if (isWorkflowCompositionRun(run.id)) {
      await validateWorkflowOperationBinding(store.templatesV3, run)
      return true
    }
    if (isWorkflowModelRun(run.id)) {
      const { binding, plan, stage, mixed, command } = await readWorkflowModelRun(
        store.templatesV3,
        run
      )
      if (mixed && run.stageId !== stage.id) {
        if (command) {
          const { candidate } = acceptedWorkflowModelEvidence(run, stage.id)
          const visit = run.visits.find(({ id }) => id === run.currentVisitId)
          if (visit?.handoff?.candidateId !== candidate.id) {
            throw new Error('pipeline_workflow_model_evidence_mismatch')
          }
        } else {
          acceptedWorkflowModelVisit(run, plan, stage)
        }
        if (command) {
          return true
        }
      }
      return binding.admission.sourceRevision === run.sourceRevision
    }
    return (
      await store.templatesV2.getVersion({
        engineVersion: 2,
        projectId: run.workspace.projectId,
        id: run.definition.id,
        version: run.definition.version,
        digest: run.definitionDigest
      })
    ).enabled
  }
  return {
    definitionEnabled,
    stagePrompt: async (run) => {
      if (!isWorkflowCompositionRun(run.id)) {
        return undefined
      }
      const { binding, envelope } = await validateWorkflowOperationBinding(store.templatesV3, run)
      const { stage, plan, runInput } = await readWorkflowModelRun(store.templatesV3, run)
      const { accepted } = await readWorkflowCompositionEvidence(
        run,
        binding,
        envelope,
        store.operationsV3,
        store.parallelV3
      )
      const bound = bindWorkflowValues(plan, stage.inputs, stage.inputSchema, runInput, accepted)
      return workflowModelPrompt(envelope, stage, bound.values)
    },
    ...pipelineV2ResponsePorts(runtime),
    ...pipelineV2WorkerPorts(runtime, undefined, async (request) => {
      const current = await store.getV2(request.runId)
      if (!current.definitionEnabled || !(await definitionEnabled(current))) {
        throw new Error('pipeline_definition_disabled')
      }
      if (isWorkflowModelRun(current.id)) {
        await assertWorkspace(current.workspace)
        if (
          (await pipelineSourceRevision(current.workspace)) !== request.invocation.sourceRevision
        ) {
          throw new Error('pipeline_source_changed')
        }
        await assertWorkflowModelExecutorAvailable(
          store.templatesV3,
          current,
          pipelineV2LaunchEnvironment(runtime, { waitForCompleteCatalog: true })
        )
      }
      if (
        !request.previousSession &&
        request.executor.surface === 'terminal' &&
        isTuiAgent(request.executor.agent)
      ) {
        assertPipelineV2FreshTerminal(request.executor.agent, runtime.requireStore().getSettings())
      }
    }),
    sourceRevision: async (workspace) => {
      await assertWorkspace(workspace)
      return pipelineSourceRevision(workspace)
    },
    reviewCommit: pipelineReviewCommit,
    checks: runPipelineV2Checks
  }
}
type PipelineV2Pump = Pick<PipelineRuntime, 'store' | 'controller' | 'assertWorkspace'>

async function holdAfterPumpFailure(service: PipelineV2Pump, run: PipelineV2Run, error: unknown) {
  if (isPipelineStoreOutcomeUnknown(error)) {
    return
  }
  console.error('[pipelines] V2 pipeline advancement failed:', run.id, error)
  if (run.state === 'reconciliation_required') {
    return
  }
  try {
    await service.controller.withInvocationLock(run.id, async () => {
      await service.store.commandV2(
        run.id,
        {
          requestId: `v2:${run.id}:${run.revision}:runtime-failure`,
          expectedRevision: run.revision,
          expectedInstanceId: run.workspace.instanceId,
          command: { kind: 'uncertain', reason: 'pipeline_runtime_validation_failed' }
        },
        { currentVisitId: run.currentVisitId, activeInvocationId: run.activeInvocationId }
      )
    })
  } catch (holdError) {
    if (
      !(holdError instanceof Error) ||
      ![
        'pipeline_revision_conflict',
        'pipeline_workspace_instance_changed',
        'pipeline_invocation_conflict',
        'pipeline_invocation_still_running',
        'pipeline_store_outcome_unknown'
      ].includes(holdError.message)
    ) {
      console.error('[pipelines] V2 pipeline hold failed:', run.id, holdError)
    }
  }
}

export async function pumpPipelineV2(service: PipelineV2Pump): Promise<void> {
  for (let run of await service.store.pendingV2()) {
    if (isWebFixtureRunId(run.id) || (!run.activeInvocationId && run.state !== 'running')) {
      continue
    }
    try {
      await service.assertWorkspace(run.workspace)
    } catch (error) {
      await holdAfterPumpFailure(service, run, error)
      continue
    }
    while (true) {
      try {
        await service.controller.advance(run.id)
      } catch (error) {
        await holdAfterPumpFailure(service, run, error)
        break
      }
      let next
      try {
        next = await service.store.getV2(run.id)
      } catch (error) {
        console.error('[pipelines] V2 pipeline read after advance failed:', run.id, error)
        break
      }
      if (next.revision === run.revision || next.activeInvocationId || next.state !== 'running') {
        break
      }
      run = next
    }
  }
}
export function observePipelineV2RuntimeInput(
  runtime: PipelineV2InputOwner,
  service: Pick<PipelineRuntime, 'store'>
): () => void {
  return registerPipelineV2InputObserver(runtime, async (event) => {
    for (const run of await service.store.pendingV2()) {
      const candidate = run.candidates.find(
        (value) => value.id === run.pendingDecision?.candidateId
      )
      const binding = run.invocations.find((value) => value.id === candidate?.invocationId)?.session
      if (
        binding &&
        ((event.handle && binding.terminalHandle === event.handle) ||
          (event.ptyId && binding.paneKey && getPtyIdForPaneKey(binding.paneKey) === event.ptyId))
      ) {
        await observePipelineV2RawInput(service.store, binding, {
          receiptId: event.receiptId,
          accepted: false,
          uncertainDelivery: event.uncertainDelivery,
          queryReply: false,
          submitKeyOnly: event.submitKeyOnly
        })
      }
    }
  })
}
