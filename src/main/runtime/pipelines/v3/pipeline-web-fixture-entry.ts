import type { OperationPin } from '../../../../shared/pipelines/v3/pipeline-operation-manifest'
import type {
  OperationInvocation,
  OperationTargetPin
} from '../../../../shared/pipelines/v3/pipeline-operation-receipts'
import {
  PIPELINE_WEB_FIXTURE,
  PIPELINE_WEB_FIXTURE_VERSION,
  PIPELINE_WEB_FIXTURE_VIEWPORT,
  PipelineWebFixtureInput,
  PipelineWebFixtureResult,
  type PipelineWebFixtureReport
} from '../../../../shared/pipelines/v3/pipeline-web-fixture'
import type { OperationReceipt } from './pipeline-operation-contract'
import { operationSha256 } from './pipeline-operation-registry'
import { resourceAttempt } from './pipeline-operation-settlement'
import type { PipelineOperationStage } from './pipeline-operation-stage'
import {
  observeLocalPipelineTarget,
  type PipelineResourceWorkspace
} from './pipeline-local-targets'
import type { PipelineResourceStorePort } from './pipeline-resource-store-port'

type Reports = Pick<PipelineResourceStorePort['reports'], 'cleanup' | 'cleanupReceipt'>
export const WEB_FIXTURE_OWNER_CANCELLED = 'pipeline_fixture_owner_cancelled'

function isWebFixture(pin: OperationPin): boolean {
  return pin.id === PIPELINE_WEB_FIXTURE && pin.revision === PIPELINE_WEB_FIXTURE_VERSION
}

export async function executePipelineWebFixture(
  stage: PipelineOperationStage,
  launch: {
    invocation: OperationInvocation
    operation: OperationPin
    workspace: PipelineResourceWorkspace
    hostInstallationId: string
    runtimeId: string
    reportId: string
    scenario: PipelineWebFixtureInput['scenario']
    expectedIncarnation?: string
  },
  signal?: AbortSignal
): Promise<OperationReceipt> {
  const { invocation, operation, workspace } = launch
  const observed = await observeLocalPipelineTarget(workspace, 'workspace')
  if (
    !isWebFixture(operation) ||
    workspace.hostId !== invocation.hostId ||
    workspace.projectId !== invocation.projectId ||
    workspace.instanceId !== invocation.workspaceInstanceId ||
    observed?.expected.kind !== 'existing' ||
    (launch.expectedIncarnation && observed.expected.incarnation !== launch.expectedIncarnation)
  ) {
    throw new Error('pipeline_fixture_scope_changed')
  }
  const inputs = webFixtureOperationInput(launch, observed.expected.incarnation)
  return stage.execute(
    { invocation, operation, targetPin: webFixtureReportTarget(invocation, inputs), inputs },
    signal
  )
}

export function webFixtureOperationInput(
  launch: {
    workspace: PipelineResourceWorkspace
    hostInstallationId: string
    runtimeId: string
    reportId: string
    scenario: PipelineWebFixtureInput['scenario']
  },
  incarnation: string
): PipelineWebFixtureInput {
  const { workspace } = launch
  return PipelineWebFixtureInput.parse({
    recipeVersion: PIPELINE_WEB_FIXTURE_VERSION,
    reportId: launch.reportId,
    scenario: launch.scenario,
    hostInstallationId: launch.hostInstallationId,
    runtimeId: launch.runtimeId,
    viewport: PIPELINE_WEB_FIXTURE_VIEWPORT,
    workspace: {
      id: workspace.id,
      instanceId: workspace.instanceId,
      incarnation,
      kind: workspace.kind
    }
  })
}

export function webFixtureReportTarget(
  invocation: Pick<OperationInvocation, 'hostId' | 'workspaceInstanceId'>,
  inputs: PipelineWebFixtureInput
): OperationTargetPin {
  return {
    hostId: invocation.hostId,
    namespace: 'fixture.report',
    slot: { workspaceInstanceId: invocation.workspaceInstanceId, key: inputs.reportId },
    expected: { kind: 'absent' }
  }
}

function reportCleanupRequest(receipt: OperationReceipt) {
  const { claim, effect, identity } = receipt
  const observed = effect.observation?.observed
  if (!claim || effect.state !== 'applied' || !observed || identity.request.intent !== 'write') {
    return
  }
  const attempt = resourceAttempt(identity)
  const effectId = `web-fixture-cleanup:${operationSha256(attempt.effectId)}`
  const owner = { ...attempt, effectId, attemptId: effectId }
  const target: OperationTargetPin = {
    ...identity.request.targetPin,
    expected: { kind: 'existing', ...observed }
  }
  return { owner, target, claim }
}

export async function cleanupPipelineWebFixtureReport(
  receipt: OperationReceipt,
  reports: Reports,
  authorize: () => Promise<void>
) {
  if (!isWebFixture(receipt.identity.request.operation)) {
    throw new Error('pipeline_fixture_receipt_mismatch')
  }
  const request = reportCleanupRequest(receipt)
  if (request) {
    await authorize()
    await reports.cleanup(request.owner, request.target, request.claim)
  }
}

function outcomeOf(
  receipt: OperationReceipt,
  evidence: PipelineWebFixtureResult | undefined,
  cancelled: boolean
): PipelineWebFixtureReport['outcome'] {
  if (cancelled && !evidence) {
    return { outcome: 'skipped', status: 'cancelled', reason: WEB_FIXTURE_OWNER_CANCELLED }
  }
  const reason = evidence?.report.reason ?? receipt.reason ?? receipt.disposition
  switch (reason) {
    case 'passed':
      return { outcome: 'pass', status: 'passed', reason }
    case 'assertion_failed':
    case 'build_failed':
    case 'crash':
      return { outcome: 'fail', status: 'failed', reason }
    case 'pipeline_contract_unsupported':
    case 'operation_target_unsupported':
      return { outcome: 'untested', status: 'unsupported', reason }
    case 'cancelled':
    case 'operation_aborted_before_effect':
    case 'operation_acceptance_cancelled':
      return { outcome: 'skipped', status: 'cancelled', reason }
    case 'operation_exit_code':
    case 'operation_result_invalid':
    case 'operation_output_limit':
      return { outcome: 'fail', status: 'failed', reason }
  }
  if (receipt.execution?.signal && !receipt.execution.timedOut && receipt.phase === 'settled') {
    const signal = receipt.execution.signal
    if (
      signal === 'SIGSEGV' ||
      signal === 'SIGABRT' ||
      signal === 'SIGBUS' ||
      signal === 'SIGILL'
    ) {
      return { outcome: 'fail', status: 'failed', reason: 'runner_crash' }
    }
  }
  return evidence || receipt.disposition === 'blocked' || receipt.disposition === 'owner_wait'
    ? { outcome: 'skipped', status: 'blocked', reason }
    : { outcome: 'untested', status: 'untested', reason }
}

export function webFixtureOutcome(receipt: OperationReceipt, cancelled: boolean) {
  const evidence = receipt.acceptance
    ? PipelineWebFixtureResult.parse(receipt.acceptance.output)
    : undefined
  return outcomeOf(receipt, evidence, cancelled)
}

export async function projectPipelineWebFixtureReport(
  receipt: OperationReceipt,
  reports: Pick<Reports, 'cleanupReceipt'>,
  cancelled = false
): Promise<PipelineWebFixtureReport> {
  const { identity, execution, effect, acceptance } = receipt
  const operation = identity.request.operation
  if (!isWebFixture(operation)) {
    throw new Error('pipeline_fixture_receipt_mismatch')
  }
  const evidence = acceptance && PipelineWebFixtureResult.parse(acceptance.output)
  const cleanup = reportCleanupRequest(receipt)
  const reportCleanup = cleanup
    ? await reports.cleanupReceipt(cleanup.owner, cleanup.target, cleanup.claim)
    : undefined
  return {
    schemaVersion: PIPELINE_WEB_FIXTURE_VERSION,
    runId: identity.invocation.runId,
    operation,
    outcome: outcomeOf(receipt, evidence ?? undefined, cancelled),
    ...(execution && { executionReceiptId: execution.receiptId }),
    effectReceiptId: effect.receiptId,
    ...(acceptance && {
      acceptanceReceiptId: acceptance.receiptId,
      reportTarget: acceptance.target
    }),
    ...(evidence && { evidence }),
    ...(reportCleanup && { reportCleanup })
  }
}
