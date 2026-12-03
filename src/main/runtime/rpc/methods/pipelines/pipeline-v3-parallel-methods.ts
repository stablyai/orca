import {
  ParallelBranchView,
  ParallelView,
  type ParallelScope
} from '../../../../../shared/pipelines/v3/pipeline-parallel-contracts'
import {
  PIPELINE_PARALLEL_METHODS,
  ParallelPreserveParams,
  ParallelReceiptParams,
  ParallelRequestEnvelope,
  ParallelSnapshotParams
} from '../../../../../shared/rpc-contract/pipeline-v3-parallel-params'
import type { ParallelJournalPort } from '../../../pipelines/v3/pipeline-parallel-store-port'
import { parallelBranchView, parallelView } from '../../../pipelines/v3/pipeline-parallel-state'
import { defineMethod, type RpcContext } from '../../core'

type ParallelRpcPorts = {
  read(
    ctx: RpcContext,
    scope: ParallelScope
  ): Promise<Pick<ParallelJournalPort, 'read' | 'receipt'>>
  preserve(ctx: RpcContext, request: ParallelPreserveParams): Promise<ParallelView>
}

export function pipelineV3ParallelMethods(
  decode: (input: string) => unknown,
  ports: ParallelRpcPorts
) {
  return [
    defineMethod({
      name: PIPELINE_PARALLEL_METHODS.snapshot,
      params: ParallelRequestEnvelope,
      permission: 'host-admin',
      handler: async ({ jsonText }, ctx) => {
        const { expectedRuntimeId, scope } = ParallelSnapshotParams.parse(decode(jsonText))
        assertRuntime(ctx, expectedRuntimeId)
        const journal = await ports.read(ctx, scope)
        const state = await journal.read(scope)
        if (!state) {
          throw new Error('pipeline_parallel_visit_missing')
        }
        return ParallelView.parse(parallelView(state))
      }
    }),
    defineMethod({
      name: PIPELINE_PARALLEL_METHODS.receipt,
      params: ParallelRequestEnvelope,
      permission: 'host-admin',
      handler: async ({ jsonText }, ctx) => {
        const { expectedRuntimeId, attempt } = ParallelReceiptParams.parse(decode(jsonText))
        assertRuntime(ctx, expectedRuntimeId)
        const journal = await ports.read(ctx, attempt.scope)
        const receipt = await journal.receipt(attempt)
        if (!receipt) {
          throw new Error('pipeline_parallel_attempt_missing')
        }
        return ParallelBranchView.parse(
          parallelBranchView({
            attempt: receipt,
            desired: null,
            key: attempt.key,
            stageId: receipt.pin.stageId
          })
        )
      }
    }),
    defineMethod({
      name: PIPELINE_PARALLEL_METHODS.preserve,
      params: ParallelRequestEnvelope,
      permission: 'host-admin',
      handler: async ({ jsonText }, ctx) => {
        const request = ParallelPreserveParams.parse(decode(jsonText))
        assertRuntime(ctx, request.expectedRuntimeId)
        return ParallelView.parse(await ports.preserve(ctx, request))
      }
    })
  ]
}

function assertRuntime(ctx: RpcContext, expected?: string): void {
  if (expected && ctx.runtime.getRuntimeId() !== expected) {
    throw new Error('pipeline_runtime_identity_changed')
  }
}
