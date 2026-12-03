import { defineMethod, type RpcContext } from '../../core'
import {
  PipelineV2ControlParams,
  PipelineV2ReceiptParams
} from '../../../../../shared/rpc-contract/pipeline-v2-params'
import type { z } from 'zod'
import { scopedPipelineV2, pipelineV2Summary } from './pipeline-v2-scope'
import {
  pipelineV2DeliveryReceipt,
  pipelineV2RefusalReceipt
} from '../../../pipelines/v2/pipeline-v2-delivery-receipt'
import { pipelineV2Fingerprint } from '../../../../../shared/pipelines/v2/pipeline-v2-fingerprint'
import { isWorkflowCompositionRun } from '../../../../../shared/pipelines/v3/workflow-command-profile'
import { validateWorkflowOperationBinding } from '../../../pipelines/v3/workflow-operation-admission'
import { isWorkflowMixedRun } from '../../../../../shared/pipelines/v3/workflow-mixed-profile'
import { isWebFixtureRunId } from '../../../pipelines/v3/pipeline-web-fixture-run'
import { readWorkflowModelRun } from '../../../pipelines/v3/workflow-model-runtime'
import { assertPipelineV2Project } from './pipeline-v2-template-source'

async function control(
  kind: 'pause' | 'resume' | 'revalidate',
  input: z.infer<typeof PipelineV2ControlParams>,
  ctx: RpcContext
) {
  const run = await scopedPipelineV2(ctx, input)
  const service = ctx.runtime.pipelineRuntime
  const workflowResume =
    kind === 'resume' && (isWorkflowMixedRun(run.id) || isWorkflowCompositionRun(run.id))
  const fixture = isWebFixtureRunId(run.id)
  if (fixture) {
    if (kind !== 'pause' || (ctx.callerScope && ctx.callerScope.kind !== 'owner')) {
      throw new Error('pipeline_fixture_native_control_unsupported')
    }
    ctx.assertCurrentAuthorization?.()
  }
  if (workflowResume) {
    if (ctx.callerScope && ctx.callerScope.kind !== 'owner') {
      throw new Error('permission_denied')
    }
    assertPipelineV2Project(ctx, input.projectId)
  }
  const previous = await service.store.receiptV2(input.id, input.requestId)
  if (!previous && kind === 'resume') {
    if (workflowResume) {
      const { binding } = isWorkflowCompositionRun(run.id)
        ? await validateWorkflowOperationBinding(service.store.templatesV3, run)
        : await readWorkflowModelRun(service.store.templatesV3, run)
      if (binding.key.projectId !== input.projectId) {
        throw new Error('pipeline_workflow_run_pin_mismatch')
      }
    } else {
      await service.store.templatesV2.resolve({
        engineVersion: 2,
        projectId: run.workspace.projectId,
        id: run.definition.id,
        version: run.definition.version,
        digest: run.definitionDigest
      })
    }
  }
  const command =
    kind === 'revalidate'
      ? {
          kind,
          sourceRevision:
            previous?.sourceRevision ?? (await service.v2Ports.sourceRevision(run.workspace))
        }
      : { kind }
  if (workflowResume) {
    ctx.assertCurrentAuthorization?.()
  }
  const next = await service.store.commandV2(input.id, {
    requestId: input.requestId,
    expectedRevision: input.expectedRevision,
    expectedInstanceId: input.expectedInstanceId,
    command
  })
  if (fixture) {
    service.webFixtureV3.cancel(run.id)
  }
  service.wake()
  return {
    contractVersion: 2 as const,
    run: pipelineV2Summary(next),
    receipt: await service.store.receiptV2(input.id, input.requestId)
  }
}
export const PIPELINE_V2_CONTROL_METHODS = [
  defineMethod({
    name: 'pipeline.v2.pause',
    permission: 'workspace',
    params: PipelineV2ControlParams,
    handler: (input, ctx) => control('pause', input, ctx)
  }),
  defineMethod({
    name: 'pipeline.v2.resume',
    permission: 'host-admin',
    params: PipelineV2ControlParams,
    handler: (input, ctx) => control('resume', input, ctx)
  }),
  defineMethod({
    name: 'pipeline.v2.revalidate',
    permission: 'host-admin',
    params: PipelineV2ControlParams,
    handler: (input, ctx) => control('revalidate', input, ctx)
  }),
  defineMethod({
    name: 'pipeline.v2.receipt',
    permission: 'workspace',
    params: PipelineV2ReceiptParams,
    handler: async (input, ctx) => {
      const run = await scopedPipelineV2(ctx, input)
      const receipt = await ctx.runtime.pipelineRuntime.store.receiptV2(input.id, input.requestId)
      if (
        receipt &&
        (receipt.kind !== input.kind ||
          receipt.inputRevision !== input.expectedRevision ||
          receipt.workspaceInstanceId !== input.expectedInstanceId)
      ) {
        throw new Error('pipeline_request_conflict')
      }
      const invocation =
        input.kind === 'reserve'
          ? run.invocations.find(
              (value) =>
                value.id ===
                `discussion:${pipelineV2Fingerprint({ id: input.id, requestId: input.requestId })}`
            )
          : undefined
      return {
        contractVersion: 2 as const,
        receipt,
        ...(input.kind === 'reserve'
          ? {
              delivery: invocation
                ? ((await pipelineV2DeliveryReceipt(
                    ctx.runtime.pipelineRuntime.store,
                    invocation
                  )) ?? null)
                : null,
              refusal: invocation
                ? ((await pipelineV2RefusalReceipt(
                    ctx.runtime.pipelineRuntime.store,
                    invocation
                  )) ?? null)
                : null
            }
          : {})
      }
    }
  })
]
