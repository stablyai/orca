import {
  digestPipelineJson,
  encodePipelineJson
} from '../../../../shared/pipelines/v3/canonical-json'
import {
  PipelineV2Run,
  type PipelineV2Invocation
} from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import { PipelineWebFixtureResult } from '../../../../shared/pipelines/v3/pipeline-web-fixture'
import type { OperationReceipt } from './pipeline-operation-contract'
import type { PipelineOperationJournal } from './pipeline-operation-journal'
import type { PipelineResourceComponent } from './pipeline-resource-component'
import { assertWebFixtureReceipt, webFixtureEffectId } from './pipeline-web-fixture-run'
import { webFixtureOutcome } from './pipeline-web-fixture-entry'
import type { WorkflowOperationSettlement } from './workflow-operation-store'

type Stores = {
  run: (id: string) => PipelineV2Run
  resources: PipelineResourceComponent
  operations: PipelineOperationJournal
}

type WebFixtureReportWrite = {
  runId: string
  expectedRevision: number
  claim: Parameters<PipelineResourceComponent['reports']['write']>[0]
  input: Parameters<PipelineResourceComponent['reports']['write']>[1]
}

function assertOwner(run: PipelineV2Run, invocationId: string, expectedRevision: number) {
  if (
    run.revision !== expectedRevision ||
    !run.definitionEnabled ||
    run.activeInvocationId !== invocationId ||
    !['running', 'reconciliation_required'].includes(run.state)
  ) {
    throw new Error('pipeline_fixture_owner_changed')
  }
}

function writeWebFixtureReport(request: WebFixtureReportWrite, stores: Stores) {
  return stores.resources.journal.write(() => {
    const { claim, input } = request
    const run = stores.run(request.runId)
    assertOwner(run, claim.owner.invocationId, request.expectedRevision)
    const receipt = stores.operations.read(claim.owner.effectId)
    if (
      !receipt ||
      receipt.phase !== 'applying' ||
      receipt.effect.state !== 'unknown' ||
      receipt.execution?.state !== 'result' ||
      encodePipelineJson(receipt.claim) !== encodePipelineJson(claim) ||
      receipt.identity.payloadDigest !== input.requestDigest ||
      receipt.identity.invocation.idempotencyKey !== input.key ||
      digestPipelineJson(PipelineWebFixtureResult.parse(receipt.execution.result)) !== input.text
    ) {
      throw new Error('pipeline_fixture_receipt_mismatch')
    }
    assertWebFixtureReceipt(run, receipt.identity)
    return stores.resources.reports.write(claim, input)
  })
}

function acceptWebFixtureReceipt(
  expectedRevision: number,
  previous: OperationReceipt,
  acceptance: NonNullable<OperationReceipt['acceptance']>,
  stores: Pick<Stores, 'operations' | 'run'>
) {
  const { runId, invocationId } = previous.identity.invocation
  const run = stores.run(runId)
  assertOwner(run, invocationId, expectedRevision)
  assertWebFixtureReceipt(run, previous.identity)
  return stores.operations.update(previous, { disposition: 'accepted', reason: null, acceptance })
}

function settleWebFixtureRun(
  current: PipelineV2Run,
  request: {
    expectedRunRevision: number
    workspaceInstanceId: string
    invocationId: string
    effectRevision: number
  },
  operations: Pick<PipelineOperationJournal, 'read'>
) {
  const { expectedRunRevision, workspaceInstanceId, invocationId, effectRevision } = request
  if (
    current.revision !== expectedRunRevision ||
    current.workspace.instanceId !== workspaceInstanceId ||
    current.activeInvocationId !== invocationId ||
    !current.definitionEnabled ||
    !['running', 'reconciliation_required', 'paused'].includes(current.state)
  ) {
    throw new Error('pipeline_revision_conflict')
  }
  const run = structuredClone(current)
  const invocation = run.invocations.find(({ id }) => id === invocationId)
  const receipt = operations.read(webFixtureEffectId(invocationId))
  if (!invocation || !receipt || receipt.revision !== effectRevision) {
    throw new Error('pipeline_fixture_receipt_mismatch')
  }
  assertWebFixtureReceipt(run, receipt.identity)
  if (receipt.effect.state === 'unknown') {
    throw new Error('pipeline_fixture_effect_unconfirmed')
  }
  finish(run, invocation, receipt)
  run.revision++
  run.eventSequence++
  return PipelineV2Run.parse(run)
}

export const WEB_FIXTURE_STORE_OPS = ['writeReport', 'acceptReceipt', 'settleRun'] as const

export function createWebFixtureStore(
  stores: () => Stores,
  settle: (
    request: WorkflowOperationSettlement,
    apply: (run: PipelineV2Run) => PipelineV2Run
  ) => PipelineV2Run
) {
  return {
    writeReport: (request: WebFixtureReportWrite) => writeWebFixtureReport(request, stores()),
    acceptReceipt: (
      revision: number,
      previous: OperationReceipt,
      acceptance: NonNullable<OperationReceipt['acceptance']>
    ) => acceptWebFixtureReceipt(revision, previous, acceptance, stores()),
    settleRun: (request: WorkflowOperationSettlement) =>
      settle(request, (run) => settleWebFixtureRun(run, request, stores().operations))
  }
}

type WebFixtureStore = ReturnType<typeof createWebFixtureStore>
export type WebFixtureStorePort = {
  [K in (typeof WEB_FIXTURE_STORE_OPS)[number]]: (
    ...args: Parameters<WebFixtureStore[K]>
  ) => ReturnType<WebFixtureStore[K]> | Promise<ReturnType<WebFixtureStore[K]>>
}

function finish(run: PipelineV2Run, invocation: PipelineV2Invocation, receipt: OperationReceipt) {
  const visit = run.visits.find(({ id }) => id === invocation.visitId)!
  const outcome = webFixtureOutcome(receipt, run.state === 'paused')
  invocation.state = 'settled'
  delete run.activeInvocationId
  if (outcome.outcome === 'pass') {
    run.state = 'completed'
    visit.state = 'completed'
    delete run.reason
  } else {
    run.state = 'failed'
    visit.state = outcome.status === 'cancelled' ? 'interrupted' : 'blocked'
    run.reason = outcome.reason
  }
}
