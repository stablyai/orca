import { defineMethod, type RpcContext } from '../../core'
import { PipelineV2ControlParams } from '../../../../../shared/rpc-contract/pipeline-v2-params'
import type { z } from 'zod'
import { scopedPipelineV2, pipelineV2Summary, assertPipelineV2Runtime } from './pipeline-v2-scope'
import {
  readPipelineV2ResponseRecovery,
  finishPipelineV2ResponseRecovery
} from '../../../pipelines/v2/pipeline-v2-response-recovery'
import { commandPipelineV2 } from '../../../pipelines/v2/pipeline-v2-execution'
import {
  pipelineV2DispatchSettlementCommand,
  pipelineV2SettlementHold
} from '../../../pipelines/v2/pipeline-v2-native-disposition'
import type { PipelineV2Run } from '../../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import { readPipelineV2ResponsePin } from '../../../pipelines/v2/pipeline-v2-response'
import { isPipelineV2CheckInvocation } from '../../../pipelines/v2/pipeline-v2-check-recovery'
import { readPipelineV2CheckSource } from '../../../pipelines/v2/pipeline-v2-recovery'

async function finishReconciliation(ctx: RpcContext, run: PipelineV2Run) {
  const { store, v2Ports } = ctx.runtime.pipelineRuntime
  const invocation = run.invocations.find((value) => value.id === run.activeInvocationId)
  if (!invocation) {
    return run
  }
  const responsePinned = Boolean(
    await readPipelineV2ResponsePin(store, invocation, v2Ports.responseRequest)
  )
  const candidate = run.candidates.find((value) => value.id === invocation.candidateId)
  const settlement = await v2Ports.settlement(invocation, candidate, responsePinned)
  const hold = pipelineV2SettlementHold(settlement)
  if (hold) {
    throw new Error(hold)
  }
  if (responsePinned && settlement !== 'interrupted' && settlement !== 'stopped') {
    return finishPipelineV2ResponseRecovery(store, v2Ports, run)
  }
  if (settlement === 'reported' && run.state === 'reconciliation_required') {
    await commandPipelineV2(store, run.id, { kind: 'reconcile', invocationId: invocation.id })
    return commandPipelineV2(store, run.id, { kind: 'settle', invocationId: invocation.id })
  }
  const command = pipelineV2DispatchSettlementCommand(invocation, settlement)
  if (!command) {
    throw new Error('pipeline_reconciliation_required')
  }
  return commandPipelineV2(store, run.id, command)
}

async function recover(
  kind: 'reconcile' | 'retry',
  input: z.infer<typeof PipelineV2ControlParams>,
  ctx: RpcContext
) {
  const run = await scopedPipelineV2(ctx, input)
  const service = ctx.runtime.pipelineRuntime
  const previous = await service.store.receiptV2(input.id, input.requestId)
  if (previous) {
    if (
      previous.kind !== kind ||
      previous.inputRevision !== input.expectedRevision ||
      previous.workspaceInstanceId !== input.expectedInstanceId
    ) {
      throw new Error('pipeline_request_conflict')
    }
    const invocation = run.invocations.find((value) => value.id === run.activeInvocationId)
    const current =
      kind === 'reconcile' &&
      invocation &&
      !isPipelineV2CheckInvocation(run, invocation) &&
      invocation.inputRevision < previous.inputRevision
        ? await finishReconciliation(ctx, run)
        : run
    return { contractVersion: 2 as const, receipt: previous, run: pipelineV2Summary(current) }
  }
  if (run.revision !== input.expectedRevision) {
    throw new Error('pipeline_revision_conflict')
  }
  let command
  let checkSourceRevision: string | null | undefined
  if (kind === 'reconcile') {
    const invocation = run.invocations.find((value) => value.id === run.activeInvocationId)
    if (run.state !== 'reconciliation_required' || !invocation?.dispatchId || !invocation.session) {
      throw new Error('pipeline_reconciliation_required')
    }
    if (isPipelineV2CheckInvocation(run, invocation)) {
      checkSourceRevision = await readPipelineV2CheckSource(service.v2Ports, run, invocation)
      command = { kind, invocationId: invocation.id }
    } else {
      const responsePinned = Boolean(
        await readPipelineV2ResponsePin(service.store, invocation, service.v2Ports.responseRequest)
      )
      const candidate = run.candidates.find((value) => value.id === invocation.candidateId)
      const settlement = await service.v2Ports.settlement(invocation, candidate, responsePinned)
      const hold = pipelineV2SettlementHold(settlement)
      if (hold) {
        throw new Error(hold)
      }
      const recovered =
        responsePinned && settlement !== 'interrupted' && settlement !== 'stopped'
          ? await readPipelineV2ResponseRecovery(service.store, service.v2Ports, run, invocation)
          : undefined
      const response = recovered?.state === 'result' ? recovered.response : undefined
      const responseInterruption =
        recovered?.state === 'interrupted' ? recovered.observation : undefined
      if (!response && !responseInterruption && settlement === 'pending') {
        throw new Error('pipeline_reconciliation_required')
      }
      command = {
        kind,
        invocationId: invocation.id,
        ...(response ? { response } : {}),
        ...(responseInterruption ? { responseInterruption } : {})
      }
    }
  } else {
    await service.store.templatesV2.resolve({
      engineVersion: 2,
      projectId: run.workspace.projectId,
      id: run.definition.id,
      version: run.definition.version,
      digest: run.definitionDigest
    })
    command = { kind, sourceRevision: await service.v2Ports.sourceRevision(run.workspace) }
  }
  await service.assertWorkspace(run.workspace)
  assertPipelineV2Runtime(ctx, input.expectedRuntimeId)
  let next = await service.store.commandV2(
    input.id,
    {
      requestId: input.requestId,
      expectedRevision: input.expectedRevision,
      expectedInstanceId: input.expectedInstanceId,
      command
    },
    checkSourceRevision
  )
  if (kind === 'reconcile' && checkSourceRevision === undefined) {
    next = await finishReconciliation(ctx, next)
  }
  service.wake()
  return {
    contractVersion: 2 as const,
    receipt: await service.store.receiptV2(input.id, input.requestId),
    run: pipelineV2Summary(next)
  }
}
export const PIPELINE_V2_RECOVERY_METHODS = [
  defineMethod({
    name: 'pipeline.v2.reconcile',
    permission: 'host-admin',
    params: PipelineV2ControlParams,
    handler: (input, ctx) =>
      ctx.runtime.pipelineRuntime.controller.withInvocationLock(input.id, () =>
        recover('reconcile', input, ctx)
      )
  }),
  defineMethod({
    name: 'pipeline.v2.retry',
    permission: 'host-admin',
    params: PipelineV2ControlParams,
    handler: (input, ctx) =>
      ctx.runtime.pipelineRuntime.controller.withInvocationLock(input.id, () =>
        recover('retry', input, ctx)
      )
  })
]
