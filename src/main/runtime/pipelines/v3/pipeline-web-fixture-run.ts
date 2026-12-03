import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import * as z from 'zod'
import {
  decodePipelineJson,
  digestPipelineJson,
  encodePipelineJson
} from '../../../../shared/pipelines/v3/canonical-json'
import { PipelineWebFixtureRunParams } from '../../../../shared/rpc-contract/pipeline-v3-web-fixture-params'
import { OperationDigest } from '../../../../shared/pipelines/v3/pipeline-operation-manifest'
import type { OperationInvocation } from '../../../../shared/pipelines/v3/pipeline-operation-receipts'
import { compilePipelineV2 } from '../../../../shared/pipelines/v2/pipeline-v2-compiler'
import {
  PipelineV2Admission,
  type PipelineV2Run
} from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import type { PipelineV2Command } from '../../../../shared/pipelines/v2/pipeline-v2-mutations'
import type { PipelineResourceWorkspace } from './pipeline-local-targets'
import type { OperationIdentity } from './pipeline-operation-contract'
import { webFixtureOperationInput, webFixtureReportTarget } from './pipeline-web-fixture-entry'

const stageId = 'web-fixture'
const marker = 'fixture.web-app@1'
const Binding = lazyZodSchema(() =>
  z.strictObject({
    request: PipelineWebFixtureRunParams,
    incarnation: OperationDigest
  })
)

export function webFixtureRunId(request: PipelineWebFixtureRunParams) {
  return `v3-web-fixture:${digestPipelineJson([request.projectId, request.requestId]).slice(0, 48)}`
}

export function isWebFixtureRunId(id: string) {
  return /^v3-web-fixture:[0-9a-f]{48}$/.test(id)
}

export function webFixtureEffectId(invocationId: string) {
  return `web-fixture:${digestPipelineJson(invocationId)}`
}

export function webFixtureWorkspaceKey(admission: PipelineV2Admission) {
  if (isWebFixtureRunId(admission.id)) {
    readWebFixtureBinding(admission)
    return admission.id
  }
  return undefined
}

export function assertWebFixtureCommand(run: PipelineV2Run, command: PipelineV2Command) {
  if (!isWebFixtureRunId(run.id)) {
    return
  }
  if (command.kind === 'pause' || command.kind === 'uncertain') {
    return
  }
  if (
    command.kind !== 'reserve' ||
    command.purpose !== 'stage' ||
    command.invocationId !== `${run.id}:invocation:1` ||
    command.sourceRevision !== run.sourceRevision
  ) {
    throw new Error('pipeline_fixture_native_control_unsupported')
  }
}

function definition(projectId: string) {
  return compilePipelineV2({
    schemaVersion: 2,
    id: 'web-fixture',
    projectId,
    version: '1',
    title: 'Local web fixture',
    description: '',
    entryStageId: stageId,
    completionPolicy: { kind: 'workflow_complete' },
    limits: { maxInvocations: 1, maxDiscussionTurns: 1 },
    stages: [
      {
        id: stageId,
        kind: 'checks',
        title: 'Web fixture',
        instructions: '',
        expectedResult: 'Build-bound fixture report',
        inputs: { task: true, stageIds: [] },
        ownerGate: { enabled: false, reworkTargetStageId: stageId },
        maxReentries: 0,
        executor: { checkIds: [marker] },
        checkOutcomeMap: { passed: 'passed', failed: 'failed' },
        outcomes: [
          {
            id: 'passed',
            title: 'Passed',
            criterion: 'Fixture passed',
            target: { kind: 'finish' }
          },
          {
            id: 'failed',
            title: 'Failed',
            criterion: 'Fixture failed',
            target: { kind: 'stage', stageId }
          }
        ]
      }
    ]
  })
}

export function webFixtureAdmission(
  request: PipelineWebFixtureRunParams,
  workspace: PipelineResourceWorkspace,
  incarnation: string,
  sourceRevision: string,
  baseCommit: string
) {
  const id = webFixtureRunId(request)
  const { kind: _kind, ...nativeWorkspace } = workspace
  return PipelineV2Admission.parse({
    id,
    requestId: `${id}:create`,
    task: encodePipelineJson({ request, incarnation }),
    workspace: nativeWorkspace,
    definition: definition(workspace.projectId),
    sourceRevision,
    baseCommit,
    waitForSetup: false,
    effectiveExecutors: {},
    checkSnapshot: []
  })
}

export function readWebFixtureBinding(
  run: Pick<PipelineV2Run, 'id' | 'task' | 'definition' | 'workspace'>
) {
  if (!isWebFixtureRunId(run.id)) {
    throw new Error('pipeline_not_found')
  }
  const binding = Binding.parse(decodePipelineJson(run.task))
  const { request } = binding
  const { workspace } = run
  if (
    webFixtureRunId(request) !== run.id ||
    run.definition.digest !== definition(workspace.projectId).digest ||
    workspace.hostId !== 'local' ||
    workspace.projectId !== request.projectId ||
    workspace.instanceId !== request.expectedInstanceId ||
    workspace.id !== request.workspaceId
  ) {
    throw new Error('pipeline_fixture_scope_changed')
  }
  return binding
}

export function webFixtureOperationSubject(run: PipelineV2Run) {
  const binding = readWebFixtureBinding(run)
  const invocation = run.invocations[0]
  if (!invocation) {
    return undefined
  }
  if (
    run.invocations.length !== 1 ||
    invocation.id !== `${run.id}:invocation:1` ||
    invocation.purpose !== 'stage' ||
    invocation.visitId !== run.currentVisitId ||
    invocation.sourceRevision !== run.sourceRevision
  ) {
    throw new Error('pipeline_fixture_invocation_changed')
  }
  const { request, incarnation } = binding
  const effectId = webFixtureEffectId(invocation.id)
  const identity: OperationInvocation = {
    hostId: run.workspace.hostId,
    workspaceInstanceId: run.workspace.instanceId,
    projectId: run.workspace.projectId,
    runId: run.id,
    visitId: invocation.visitId,
    invocationId: invocation.id,
    effectId,
    attemptId: `${effectId}:attempt:1`,
    requestId: effectId,
    idempotencyKey: effectId,
    definitionDigest: run.definitionDigest,
    sourceDigest: digestPipelineJson(invocation.sourceRevision),
    buildDigest: digestPipelineJson([request.operation, invocation.sourceRevision, run.baseCommit]),
    runRevision: invocation.inputRevision + 1
  }
  const launch = {
    invocation: identity,
    operation: request.operation,
    workspace: { ...run.workspace, kind: 'git' as const },
    hostInstallationId: request.expectedHostId,
    runtimeId: request.expectedRuntimeId,
    reportId: `${effectId}:attempt:1`,
    scenario: request.scenario,
    expectedIncarnation: incarnation
  }
  const inputs = webFixtureOperationInput(launch, incarnation)
  const operationRequest = {
    operation: request.operation,
    targetPin: webFixtureReportTarget(identity, inputs),
    intent: 'write' as const,
    inputs
  }
  return { launch, invocation, identity, operationRequest }
}

export function assertWebFixtureReceipt(run: PipelineV2Run, receipt: OperationIdentity) {
  const subject = webFixtureOperationSubject(run)
  if (
    !subject ||
    encodePipelineJson(subject.identity) !== encodePipelineJson(receipt.invocation) ||
    encodePipelineJson(subject.operationRequest) !== receipt.requestText ||
    encodePipelineJson(receipt.request) !== receipt.requestText ||
    digestPipelineJson(receipt.request) !== receipt.payloadDigest
  ) {
    throw new Error('pipeline_fixture_receipt_mismatch')
  }
  return subject
}
