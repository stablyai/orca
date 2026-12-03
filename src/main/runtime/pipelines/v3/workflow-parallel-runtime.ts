import { workflowParallelOwnerActions } from './workflow-parallel-owner-actions'
import { pipelineCommit } from '../pipeline-evidence'
import { readWorkflowCompositionEvidence } from './workflow-composition-evidence'
import { validateWorkflowOperationBinding } from './workflow-operation-admission'
import { workflowParallelAgents } from './workflow-parallel-agents'
import { digestPipelineJson } from '../../../../shared/pipelines/v3/canonical-json'
import type { PipelineV2Command } from '../../../../shared/pipelines/v2/pipeline-v2-mutations'
import type {
  PipelineV2Invocation,
  PipelineV2Run
} from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { PipelineStorePort } from '../pipeline-store-port'
import { matchesParallelRunFence, PARALLEL_SESSION_ID } from './pipeline-parallel-authority'
import type { ParallelJournalPort } from './pipeline-parallel-store-port'
import { PipelineParallelStage } from './pipeline-parallel-stage'
import type { ParallelRunFence } from './pipeline-parallel-state'
import { pipelineParallelWorkspacePlacement } from './pipeline-parallel-workspaces'
import { PipelineResourceService } from './pipeline-resource-service'
import { pipelineResourceWorkspaceLookup } from './pipeline-resource-workspaces'
import type { WorkflowEngineEnvironment } from './workflow-native-run-binding'
import { supportsWorkspaceCommandHost } from './workflow-command-process'
import {
  bindWorkflowParallelPins,
  loadWorkflowParallel,
  workflowParallelScope
} from './workflow-parallel-admission'
import { workflowParallelCommands } from './workflow-parallel-commands'
import type { OperationScope } from '../../../../shared/pipelines/v3/pipeline-operation-receipts'
import { readParallelCommandReceipt, readParallelRunStatus } from './workflow-parallel-status'
import { workflowParallelSubmission } from './workflow-parallel-join'

export type WorkflowParallelEnvironment = Pick<
  WorkflowEngineEnvironment,
  'templates' | 'sourceRevision' | 'assertWorkspace'
> & {
  store: Pick<PipelineStorePort, 'getV2' | 'commandV2' | 'resourcesV3' | 'operationsV3'>
  journal: ParallelJournalPort
  runtime: OrcaRuntimeService
}

function active(run: PipelineV2Run) {
  return run.invocations.find(({ id }) => id === run.activeInvocationId)
}

function runFence(run: PipelineV2Run, invocation: PipelineV2Invocation): ParallelRunFence {
  return {
    invocationId: invocation.id,
    inputRevision: invocation.inputRevision,
    sourceRevision: invocation.sourceRevision,
    expectedRunRevision: run.revision
  }
}

export function workflowParallelRuntime(env: WorkflowParallelEnvironment) {
  const { store, templates, journal } = env
  const lookupWorkspace = pipelineResourceWorkspaceLookup(env.runtime)
  const resources = new PipelineResourceService(store.resourcesV3, lookupWorkspace)
  const runner = workflowParallelCommands({
    operations: store.operationsV3,
    journal,
    resources,
    lookupWorkspace
  })
  const agents = workflowParallelAgents(
    env.runtime,
    journal,
    pipelineResourceWorkspaceLookup(env.runtime, { activeOnly: true })
  )
  const place = pipelineParallelWorkspacePlacement(env.runtime)

  function command(run: PipelineV2Run, value: PipelineV2Command) {
    return store.commandV2(
      run.id,
      {
        requestId: `parallel:${run.id}:${run.revision}:${value.kind}`,
        expectedRevision: run.revision,
        expectedInstanceId: run.workspace.instanceId,
        command: value
      },
      { currentVisitId: run.currentVisitId, activeInvocationId: run.activeInvocationId }
    )
  }

  const eligible = async (run: PipelineV2Run, requiresCommands: boolean) => {
    await env.assertWorkspace(run.workspace)
    return !requiresCommands || supportsWorkspaceCommandHost()
  }

  async function progress(run: PipelineV2Run, mode: 'advance' | 'restore'): Promise<boolean> {
    const loaded = await loadWorkflowParallel(templates, run)
    if (!loaded) {
      return false
    }
    const grouped = Boolean(loaded.models)
    const requiresCommands = loaded.plan.commands.size > 0
    const sourceRevision = grouped ? run.sourceRevision : loaded.binding.admission.sourceRevision
    let invocation = active(run)
    const scope = workflowParallelScope(loaded.binding, run)
    if (mode === 'advance' && run.state === 'running' && run.definitionEnabled && !invocation) {
      if (
        !(await eligible(run, requiresCommands)) ||
        (await env.sourceRevision(run.workspace)) !== sourceRevision
      ) {
        await command(run, {
          kind: 'pause',
          reason: 'pipeline_parallel_source_or_authority_changed'
        })
        return true
      }
      run = await command(run, {
        kind: 'reserve',
        purpose: 'stage',
        invocationId: `${run.id}:invocation:${run.usedInvocations + 1}`,
        sourceRevision
      })
      invocation = active(run)
    }
    if (!invocation || invocation.sourceRevision !== sourceRevision) {
      return true
    }
    if (
      mode === 'advance' &&
      run.state === 'running' &&
      run.definitionEnabled &&
      invocation.state === 'reserved'
    ) {
      run = await command(run, {
        kind: 'bind',
        invocationId: invocation.id,
        dispatchId: invocation.id,
        session: {
          kind: 'checks',
          sessionId: PARALLEL_SESSION_ID,
          compatibilityKey: run.definitionDigest
        }
      })
      invocation = active(run)
    }
    if (!invocation || invocation.session?.sessionId !== PARALLEL_SESSION_ID) {
      return true
    }
    const fence = runFence(run, invocation)
    const authorize = async () => {
      const current = await store.getV2(run.id)
      return (
        matchesParallelRunFence(current, scope, fence) &&
        (await eligible(current, requiresCommands)) &&
        (await env.sourceRevision(current.workspace)) === fence.sourceRevision
      )
    }
    if (
      grouped &&
      mode === 'advance' &&
      run.state === 'running' &&
      (await env.sourceRevision(run.workspace)) !== fence.sourceRevision
    ) {
      await command(run, { kind: 'pause', reason: 'pipeline_parallel_source_changed' })
      return true
    }
    let state = await journal.read(scope)
    if (mode === 'advance' && (!grouped || !state) && (await authorize())) {
      let pins = loaded.binding.pins
      if (grouped) {
        const { binding, envelope } = await validateWorkflowOperationBinding(templates, run)
        const { accepted } = await readWorkflowCompositionEvidence(
          run,
          binding,
          envelope,
          store.operationsV3,
          journal
        )
        pins = bindWorkflowParallelPins(
          loaded,
          fence.sourceRevision,
          await pipelineCommit(run.workspace.path),
          accepted
        )
      }
      state = await journal.sync(scope, loaded.plan.extension, pins, state?.revision ?? 0, fence)
    }
    if (
      !state ||
      state.owner?.invocationId !== invocation.id ||
      !(await eligible(run, requiresCommands))
    ) {
      return true
    }
    const job = (attempt: Parameters<typeof agents.observe>[0]['attempt']) => ({
      attempt,
      run,
      fence,
      loaded
    })
    for (const { attempt, stageId } of state.branches) {
      if (attempt?.result.state !== 'unknown') {
        continue
      }
      const model = loaded.models?.get(stageId)
      const recovered = model
        ? await agents.observe({ ...job(attempt), model }, authorize)
        : await runner.recover({
            ...job(attempt),
            entry: loaded.plan.commands.get(stageId)!,
            binding: loaded.binding,
            envelope: loaded.envelope
          })
      if (recovered && (!grouped || (await authorize()))) {
        state = await journal.settle(attempt.selector, recovered, grouped ? fence : undefined)
      }
    }
    if (mode === 'restore' || run.state !== 'running' || !run.definitionEnabled) {
      return true
    }
    const executor = new PipelineParallelStage({
      journal,
      fenceSettlement: grouped,
      authorize,
      place,
      execute: (attempt, workspace) => {
        const model = loaded.models?.get(attempt.pin.stageId)
        return model
          ? agents.start({ ...job(attempt), model }, authorize)
          : runner.run(
              {
                ...job(attempt),
                entry: loaded.plan.commands.get(attempt.pin.stageId)!,
                binding: loaded.binding,
                envelope: loaded.envelope
              },
              workspace,
              authorize
            )
      }
    })
    while (await authorize()) {
      const view = await executor.advance(scope, state.revision, undefined, fence)
      if (view.revision === state.revision) {
        break
      }
      state = (await journal.read(scope))!
    }
    if ((await env.sourceRevision(run.workspace)) !== invocation.sourceRevision) {
      return true
    }
    const result = await workflowParallelSubmission(
      store.operationsV3,
      loaded,
      run,
      invocation,
      state,
      (attempt) =>
        agents.observe({ ...job(attempt), model: loaded.models!.get(attempt.pin.stageId)! })
    )
    if (!result || !(await eligible(run, requiresCommands))) {
      return true
    }
    if (invocation.state === 'running' && (await authorize())) {
      run = await command(run, {
        kind: 'submit',
        invocationId: invocation.id,
        dispatchId: invocation.id,
        inputRevision: invocation.inputRevision,
        sourceRevision: invocation.sourceRevision,
        result
      })
      invocation = active(run)
    }
    const candidate = run.candidates.find(({ id }) => id === invocation?.candidateId)
    if (
      invocation?.state === 'submitted' &&
      candidate &&
      digestPipelineJson(candidate.result) === digestPipelineJson(result)
    ) {
      await command(run, { kind: 'settle', invocationId: invocation.id })
    }
    return true
  }

  return {
    advance: (run: PipelineV2Run) => progress(run, 'advance'),
    restore: (run: PipelineV2Run) => progress(run, 'restore'),
    preserve: workflowParallelOwnerActions(env, agents),
    receipt: (scope: OperationScope) => readParallelCommandReceipt(env, scope),
    status: (projectId: string, runId: string) => readParallelRunStatus(env, projectId, runId)
  }
}
