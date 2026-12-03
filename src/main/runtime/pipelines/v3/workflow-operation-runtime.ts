import {
  decodePipelineJson,
  encodePipelineJson
} from '../../../../shared/pipelines/v3/canonical-json'
import { assertDataValue } from '../../../../shared/pipelines/v3/data-schema'
import { isWorkflowMixedRun } from '../../../../shared/pipelines/v3/workflow-mixed-profile'
import { WorkflowContractUnsupported } from '../../../../shared/pipelines/v3/workflow-contract'
import type {
  PipelineV2Invocation,
  PipelineV2Run
} from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import type { PipelineStorePort } from '../pipeline-store-port'
import {
  resolveWorkflowOperationTarget,
  validateWorkflowOperationBinding,
  type WorkflowOperationAdmissionEnvironment
} from './workflow-operation-admission'
import type {
  OperationClaimPort,
  OperationJournalPort,
  OperationReceipt
} from './pipeline-operation-contract'
import {
  bindWorkflowOperationInput,
  hasRecordedWorkflowOperationRouteHold,
  workflowOperationIdentity,
  verifyWorkflowOperationReceipt,
  workflowEffectId
} from './workflow-operation-decision'
import { workflowOperationHost, workflowOperationCodec } from './workflow-operation-host'
import {
  assertOperationDeliveryAuthorized,
  PipelineOperationStage
} from './pipeline-operation-stage'
import {
  pipelineReportOperationAdapter,
  type PipelineReportStorePort
} from './pipeline-report-operation'
import type { WorkflowOperationDispatch } from './workflow-operation-dispatch'
import type {
  WorkflowOperationReportWrite,
  WorkflowOperationSettlement
} from './workflow-operation-store'
import { isWorkflowCommandProfile } from '../../../../shared/pipelines/v3/workflow-command-profile'
import { evaluateWorkflowCommand } from './workflow-command-visit'

export type WorkflowOperationEnvironment = Omit<WorkflowOperationAdmissionEnvironment, 'store'> & {
  store: WorkflowOperationAdmissionEnvironment['store'] & Pick<PipelineStorePort, 'commandV2'>
  operations: OperationJournalPort
  reports: Pick<PipelineReportStorePort, 'receipt' | 'observe'>
  lookupClaim: OperationClaimPort['lookup']
  settle(input: WorkflowOperationSettlement): Promise<PipelineV2Run>
  writeReport(input: WorkflowOperationReportWrite): ReturnType<PipelineReportStorePort['write']>
}

function reservation(run: PipelineV2Run) {
  return { currentVisitId: run.currentVisitId, activeInvocationId: run.activeInvocationId }
}

function holdReason(error: unknown): string {
  if (error instanceof WorkflowContractUnsupported) {
    return error.message
  }
  return error instanceof Error && /^[a-z][a-z0-9_]{1,120}$/.test(error.message)
    ? error.message
    : 'pipeline_operation_outcome_unknown'
}

async function hold(runtime: WorkflowOperationEnvironment, run: PipelineV2Run, reason: string) {
  if (
    run.state !== 'running' &&
    (run.state !== 'reconciliation_required' || run.reason === reason)
  ) {
    return
  }
  await runtime.store.commandV2(
    run.id,
    {
      requestId: `operation-hold:${run.id}:${run.revision}`,
      expectedRevision: run.revision,
      expectedInstanceId: run.workspace.instanceId,
      command: { kind: 'uncertain', reason }
    },
    reservation(run)
  )
}

async function reserve(runtime: WorkflowOperationEnvironment, run: PipelineV2Run) {
  const sourceRevision = await runtime.sourceRevision(run.workspace)
  if (sourceRevision !== run.sourceRevision) {
    throw new Error('pipeline_source_changed')
  }
  return runtime.store.commandV2(
    run.id,
    {
      requestId: `operation-reserve:${run.id}:${run.revision}`,
      expectedRevision: run.revision,
      expectedInstanceId: run.workspace.instanceId,
      command: {
        kind: 'reserve',
        invocationId: `${run.id}:invocation:${run.usedInvocations + 1}`,
        purpose: 'stage',
        sourceRevision
      }
    },
    reservation(run)
  )
}

async function evaluateOperation(
  runtime: WorkflowOperationEnvironment,
  run: PipelineV2Run,
  invocation: PipelineV2Invocation,
  prior: OperationReceipt | undefined
) {
  const { binding, envelope } = await validateWorkflowOperationBinding(runtime.templates, run)
  const { plan, pins } = envelope.body
  const stage = plan.stages.find(({ id }) => id === run.stageId)
  if (
    !stage ||
    stage.kind !== 'operation' ||
    stage.acceptance.ownerGate ||
    invocation.stageId !== stage.id ||
    invocation.visitId !== run.currentVisitId ||
    invocation.sourceRevision !==
      (isWorkflowCommandProfile(pins) ? run.sourceRevision : binding.admission.sourceRevision)
  ) {
    throw new Error('pipeline_workflow_run_pin_mismatch')
  }
  const workspace = { ...run.workspace, kind: 'git' as const }
  const current = async () => {
    await runtime.assertWorkspace(run.workspace)
    const latest = await runtime.store.getV2(run.id)
    return (
      latest.revision === run.revision &&
      latest.activeInvocationId === invocation.id &&
      latest.currentVisitId === invocation.visitId &&
      latest.definitionEnabled &&
      latest.workspace.instanceId === workspace.instanceId &&
      latest.definitionDigest === run.definitionDigest
    )
  }
  if (isWorkflowCommandProfile(pins)) {
    return evaluateWorkflowCommand(runtime, run, binding, envelope, invocation, prior, current)
  }
  const identity = workflowOperationIdentity(run, binding, invocation)
  const writeScope = { runId: run.id, expectedRunRevision: run.revision }
  const adapter = pipelineReportOperationAdapter(
    workflowOperationCodec,
    {
      receipt: (...args) => runtime.reports.receipt(...args),
      observe: (...args) => runtime.reports.observe(...args),
      write: async (claim, input) => {
        await assertOperationDeliveryAuthorized(() => authorize('execute'))
        return runtime.writeReport({ ...writeScope, claim, input })
      }
    },
    identity
  )
  const resolveHost = () => {
    const host = workflowOperationHost(runtime.readHostConfig(), adapter)
    const operation = host.resolve(workspace.projectId, pins.operations[stage.id], 'resume')
    if (host.snapshot.digest !== binding.registryDigest) {
      throw new WorkflowContractUnsupported('operation.registrySnapshot@1', 'resume')
    }
    return { host, operation }
  }
  const { host, operation } = resolveHost()
  const { intent } = operation.manifest.body
  const authorize = async (purpose: 'execute' | 'reconcile') => {
    if (
      !(await current()) ||
      (purpose === 'execute' &&
        (run.state !== 'running' ||
          (await runtime.sourceRevision(run.workspace)) !== invocation.sourceRevision))
    ) {
      return 'invocation_stale' as const
    }
    resolveHost()
    return 'allowed' as const
  }
  const execution = new PipelineOperationStage({
    codec: workflowOperationCodec,
    registry: host.registry,
    journal: runtime.operations,
    claims: {
      ...runtime.resources.forRun(run.id, workspace, 'write'),
      lookup: runtime.lookupClaim
    },
    authority: {
      authorize: (_request, _manifest, purpose) => authorize(purpose),
      accept: async (_request, output) => {
        resolveHost()
        if (
          !(await current()) ||
          (await runtime.sourceRevision(run.workspace)) !== invocation.sourceRevision
        ) {
          return 'invocation_stale'
        }
        assertDataValue(
          decodePipelineJson(encodePipelineJson(output)),
          stage.outputSchema,
          plan.$defs
        )
        return 'allowed'
      }
    }
  })
  if (prior) {
    verifyWorkflowOperationReceipt(run, binding, envelope, invocation, prior)
    // An accepted receipt still needs fresh authority to settle the native run after a lost reply.
    if (
      prior.acceptance &&
      (!(await current()) ||
        (await runtime.sourceRevision(run.workspace)) !== invocation.sourceRevision)
    ) {
      throw new Error('pipeline_source_changed')
    }
    return execution.reconcile(identity)
  }
  const { bound } = bindWorkflowOperationInput(run, binding, envelope, invocation)
  const targetPin =
    invocation.visitId === run.visits[0]?.id
      ? binding.entryTarget
      : await resolveWorkflowOperationTarget(
          runtime.resources,
          run.workspace,
          stage.target,
          bound.values[intent.instanceKeyFromInput],
          intent.kind
        )
  if (targetPin?.namespace !== 'fixture.report') {
    throw new Error('pipeline_operation_target_unavailable')
  }
  if (isWorkflowMixedRun(run.id) && targetPin.expected.kind !== 'absent') {
    throw new Error('pipeline_operation_target_changed')
  }
  return execution.execute({
    invocation: identity,
    operation: pins.operations[stage.id],
    targetPin,
    inputs: bound.values
  })
}

export function workflowOperationDispatch(
  runtime: WorkflowOperationEnvironment
): WorkflowOperationDispatch {
  return async (initial, mode, settlementRequestId) => {
    let run = initial
    if (
      !run.definitionEnabled ||
      !['running', 'reconciliation_required'].includes(run.state) ||
      hasRecordedWorkflowOperationRouteHold(run) ||
      (mode === 'advance' && run.state === 'reconciliation_required')
    ) {
      return
    }
    try {
      if (!run.activeInvocationId) {
        if (mode !== 'advance') {
          return
        }
        run = await reserve(runtime, run)
      }
      const invocation = run.invocations.find(({ id }) => id === run.activeInvocationId)
      if (!invocation) {
        return
      }
      const prior = await runtime.operations.read(workflowEffectId(invocation.id))
      if (
        !prior &&
        (mode === 'restore' ||
          run.revision !== invocation.inputRevision + 1 ||
          invocation.state !== 'reserved')
      ) {
        return
      }
      const result = await evaluateOperation(runtime, run, invocation, prior)
      if (
        !result ||
        (run.state === 'reconciliation_required' &&
          result.revision === prior?.revision &&
          result.disposition !== 'accepted')
      ) {
        return
      }
      await runtime.settle({
        runId: run.id,
        expectedRunRevision: run.revision,
        workspaceInstanceId: run.workspace.instanceId,
        invocationId: invocation.id,
        effectRevision: result.revision,
        requestId:
          settlementRequestId ??
          `${result.identity.invocation.effectId}:commit:${run.revision}:${result.revision}`
      })
    } catch (error) {
      if (
        error instanceof Error &&
        ['pipeline_revision_conflict', 'pipeline_store_outcome_unknown'].includes(error.message)
      ) {
        return
      }
      await hold(runtime, run, holdReason(error))
    }
  }
}
