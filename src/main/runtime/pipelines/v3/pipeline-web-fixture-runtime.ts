import type * as z from 'zod'
import { encodePipelineJson } from '../../../../shared/pipelines/v3/canonical-json'
import type { PipelineV2Run } from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import type {
  PipelineWebFixtureRunParams,
  PipelineWebFixtureRunResult
} from '../../../../shared/rpc-contract/pipeline-v3-web-fixture-params'
import { pipelineCommit } from '../pipeline-evidence'
import type { PipelineController } from '../pipeline-controller'
import type { OperationReceipt } from './pipeline-operation-contract'
import {
  PipelineWebFixtureAuthority,
  type PipelineWebFixtureScope,
  type WebFixtureEnvironment
} from './pipeline-web-fixture-authority'
import {
  cleanupPipelineWebFixtureReport,
  executePipelineWebFixture,
  projectPipelineWebFixtureReport,
  WEB_FIXTURE_OWNER_CANCELLED
} from './pipeline-web-fixture-entry'
import {
  assertWebFixtureReceipt,
  isWebFixtureRunId,
  webFixtureAdmission,
  webFixtureOperationSubject,
  webFixtureRunId
} from './pipeline-web-fixture-run'

function ownerCancelled(run: PipelineV2Run) {
  return run.state === 'paused' || run.reason === WEB_FIXTURE_OWNER_CANCELLED
}

function refusal(
  reason: string,
  status: 'unsupported' | 'untested' | 'cancelled' = 'unsupported',
  runId?: string
): z.infer<typeof PipelineWebFixtureRunResult> {
  return {
    type: 'refused',
    ...(runId && { runId }),
    outcome: { outcome: status === 'cancelled' ? 'skipped' : 'untested', status, reason }
  }
}

function runResult(
  run: PipelineV2Run,
  report: Awaited<ReturnType<typeof projectPipelineWebFixtureReport>> | undefined
): z.infer<typeof PipelineWebFixtureRunResult> {
  if (report) {
    return { type: 'report', report }
  }
  return ownerCancelled(run)
    ? refusal(WEB_FIXTURE_OWNER_CANCELLED, 'cancelled', run.id)
    : refusal('pipeline_fixture_receipt_unavailable', 'untested', run.id)
}

export class PipelineWebFixtureRuntime {
  private readonly owners = new Map<string, AbortController>()
  private readonly authority: PipelineWebFixtureAuthority

  constructor(
    private readonly env: WebFixtureEnvironment & {
      controller: Pick<PipelineController, 'withInvocationLock' | 'isAdvancing'>
    }
  ) {
    this.authority = new PipelineWebFixtureAuthority(env)
  }

  cancel(runId: string) {
    this.owners.get(runId)?.abort()
  }

  dispose() {
    for (const owner of this.owners.values()) {
      owner.abort()
    }
  }

  port(assertAuthorization: () => void) {
    return {
      available: (scope: PipelineWebFixtureScope) =>
        this.authority.available(scope, assertAuthorization),
      run: (scope: PipelineWebFixtureScope, request: PipelineWebFixtureRunParams) =>
        this.run(scope, request, assertAuthorization),
      report: (scope: PipelineWebFixtureScope, runId: string) =>
        this.report(scope, runId, assertAuthorization)
    }
  }

  private async run(
    scope: PipelineWebFixtureScope,
    request: PipelineWebFixtureRunParams,
    authorize: () => void
  ): Promise<z.infer<typeof PipelineWebFixtureRunResult>> {
    authorize()
    if (
      request.expectedHostId !== scope.hostId ||
      request.workspaceId !== scope.workspace.id ||
      request.projectId !== scope.workspace.projectId ||
      request.expectedInstanceId !== scope.workspace.instanceId
    ) {
      throw new Error('pipeline_fixture_scope_changed')
    }
    const { store, controller } = this.env
    const runId = webFixtureRunId(request)
    const owner = new AbortController()
    return controller.withInvocationLock(runId, async () => {
      if (await store.hasV2(runId)) {
        const existing = await store.getV2(runId)
        const binding = await this.authority.assertScopedRun(scope, existing, authorize)
        if (encodePipelineJson(request) !== encodePipelineJson(binding.request)) {
          throw new Error('pipeline_request_conflict')
        }
        return runResult(existing, await this.recover(scope, existing, authorize))
      }
      if (request.expectedRuntimeId !== scope.runtimeId) {
        throw new Error('pipeline_runtime_identity_changed')
      }
      const { kind: _kind, hostId, ...workspace } = scope.workspace
      if (hostId !== 'local' || scope.workspace.kind !== 'git') {
        return refusal('pipeline_fixture_placement_unsupported')
      }
      const pin = await this.authority.available(scope, authorize)
      if (!pin || encodePipelineJson(pin) !== encodePipelineJson(request.operation)) {
        return refusal('pipeline_fixture_grant_or_pin_unavailable')
      }
      const incarnation = await this.authority.incarnation(scope)
      if (!incarnation) {
        return refusal('pipeline_fixture_workspace_unavailable')
      }
      const admission = webFixtureAdmission(
        request,
        scope.workspace,
        incarnation,
        await this.env.sourceRevision({ ...workspace, hostId }),
        await pipelineCommit(scope.workspace.path)
      )
      authorize()
      this.owners.set(runId, owner)
      try {
        const created = await store.createV2(admission)
        await this.authority.assertScopedRun(scope, created, authorize)
        if (created.state === 'paused' || owner.signal.aborted) {
          return refusal(WEB_FIXTURE_OWNER_CANCELLED, 'cancelled', runId)
        }
        try {
          const reserved = await store.commandV2(
            runId,
            {
              requestId: `${runId}:reserve`,
              expectedRevision: created.revision,
              expectedInstanceId: created.workspace.instanceId,
              command: {
                kind: 'reserve',
                invocationId: `${runId}:invocation:1`,
                purpose: 'stage',
                sourceRevision: created.sourceRevision
              }
            },
            { currentVisitId: created.currentVisitId, activeInvocationId: undefined }
          )
          const subject = webFixtureOperationSubject(reserved)!
          const stage = this.authority.stage(scope, reserved, pin, authorize)
          await executePipelineWebFixture(stage, subject.launch, owner.signal)
        } catch (error) {
          if (
            !(error instanceof Error) ||
            ![
              'pipeline_fixture_owner_changed',
              'invocation_stale',
              'pipeline_revision_conflict'
            ].includes(error.message)
          ) {
            throw error
          }
        }
        const latest = await store.getV2(runId)
        return runResult(latest, await this.recover(scope, latest, authorize, false))
      } finally {
        this.owners.delete(runId)
      }
    })
  }

  private async report(scope: PipelineWebFixtureScope, runId: string, authorize: () => void) {
    authorize()
    const { store, controller } = this.env
    if (!isWebFixtureRunId(runId) || !(await store.hasV2(runId))) {
      return undefined
    }
    if (controller.isAdvancing(runId)) {
      const run = await store.getV2(runId)
      await this.authority.assertScopedRun(scope, run, authorize)
      const receipt = await this.readReceipt(run)
      return receipt
        ? projectPipelineWebFixtureReport(receipt, store.resourcesV3.reports, ownerCancelled(run))
        : undefined
    }
    return controller.withInvocationLock(runId, async () =>
      this.recover(scope, await store.getV2(runId), authorize)
    )
  }

  private async readReceipt(run: PipelineV2Run): Promise<OperationReceipt | undefined> {
    const subject = webFixtureOperationSubject(run)
    const receipt = subject && (await this.env.store.operationsV3.read(subject.identity.effectId))
    if (receipt) {
      assertWebFixtureReceipt(run, receipt.identity)
    }
    return receipt
  }

  private async recover(
    scope: PipelineWebFixtureScope,
    run: PipelineV2Run,
    authorize: () => void,
    reconcile = true
  ): Promise<Awaited<ReturnType<typeof projectPipelineWebFixtureReport>> | undefined> {
    try {
      return await this.recoverAtRevision(scope, run, authorize, reconcile)
    } catch (error) {
      if (
        error instanceof Error &&
        [
          'pipeline_revision_conflict',
          'pipeline_fixture_owner_changed',
          'invocation_stale'
        ].includes(error.message)
      ) {
        const latest = await this.env.store.getV2(run.id)
        if (latest.revision !== run.revision && ownerCancelled(latest)) {
          return this.recoverAtRevision(scope, latest, authorize, true)
        }
      }
      throw error
    }
  }

  private async recoverAtRevision(
    scope: PipelineWebFixtureScope,
    run: PipelineV2Run,
    authorize: () => void,
    reconcile: boolean
  ) {
    const { request } = await this.authority.assertScopedRun(scope, run, authorize)
    const { store } = this.env
    let receipt = await this.readReceipt(run)
    const cancelled = ownerCancelled(run)
    const invocationId = run.activeInvocationId
    if (receipt && invocationId) {
      if (
        !receipt.acceptance &&
        (((reconcile || cancelled) && receipt.phase === 'applying') ||
          (receipt.phase === 'settled' && receipt.reason === 'operation_acceptance_pending'))
      ) {
        const stage = this.authority.stage(scope, run, request.operation, authorize)
        receipt =
          (await stage.reconcile(
            receipt.identity.invocation,
            cancelled ? AbortSignal.abort() : undefined
          )) ?? receipt
      }
      await cleanupPipelineWebFixtureReport(receipt, store.resourcesV3.reports, async () => {
        await this.authority.assertScopedRun(scope, await store.getV2(run.id), authorize)
      })
      if (receipt.effect.state !== 'unknown') {
        await store.webFixtureV3.settleRun({
          runId: run.id,
          expectedRunRevision: run.revision,
          workspaceInstanceId: run.workspace.instanceId,
          invocationId,
          effectRevision: receipt.revision,
          requestId: `${run.id}:settle:${run.revision}:${receipt.revision}`
        })
      }
    }
    if ((!receipt || receipt.effect.state === 'unknown') && run.state === 'running') {
      await store.commandV2(
        run.id,
        {
          requestId: `${run.id}:hold:${run.revision}`,
          expectedRevision: run.revision,
          expectedInstanceId: run.workspace.instanceId,
          command: { kind: 'uncertain', reason: 'pipeline_fixture_effect_unconfirmed' }
        },
        { currentVisitId: run.currentVisitId, activeInvocationId: invocationId }
      )
    }
    return receipt
      ? projectPipelineWebFixtureReport(receipt, store.resourcesV3.reports, cancelled)
      : undefined
  }
}
