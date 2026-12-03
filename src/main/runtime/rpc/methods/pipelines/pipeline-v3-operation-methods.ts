import type { z } from 'zod'
import { defineMethod, type RpcContext } from '../../core'
import {
  PIPELINE_OPERATION_CAPABILITY,
  PIPELINE_OPERATION_METHOD,
  PipelineOperationDiscoveryParams,
  PipelineOperationReceiptParams,
  PipelineOperationReconcileParams
} from '../../../../../shared/rpc-contract/pipeline-v3-operation-params'
import type { OperationManifest } from '../../../../../shared/pipelines/v3/pipeline-operation-manifest'
import type { OperationReceipt } from '../../../pipelines/v3/pipeline-operation-contract'

export type PipelineOperationRpcPort = {
  list(input: z.infer<typeof PipelineOperationDiscoveryParams>): Promise<OperationManifest[]>
  receipt(
    input: z.infer<typeof PipelineOperationReceiptParams>
  ): Promise<OperationReceipt | undefined>
  reconcile(
    input: z.infer<typeof PipelineOperationReconcileParams>
  ): Promise<OperationReceipt | undefined>
}

function projectReceipt(receipt: OperationReceipt | undefined) {
  if (!receipt) {
    return { apiVersion: 3 as const, receipt: null }
  }
  const { identity, execution, effect, acceptance } = receipt
  return {
    apiVersion: 3 as const,
    receipt: {
      identity: {
        invocation: identity.invocation,
        operation: identity.request.operation,
        targetPin: identity.request.targetPin,
        payloadDigest: identity.payloadDigest
      },
      revision: receipt.revision,
      phase: receipt.phase,
      disposition: receipt.disposition,
      reason: receipt.reason,
      execution: execution && {
        receiptId: execution.receiptId,
        state: execution.state,
        exitCode: execution.exitCode,
        signal: execution.signal,
        timedOut: execution.timedOut,
        outputTruncated: execution.outputTruncated,
        terminationProof: execution.terminationProof,
        stdoutDigest: execution.stdoutDigest,
        stdoutBytes: execution.stdoutBytes
      },
      effect,
      acceptance
    }
  }
}

export function pipelineOperationMethods(port: (ctx: RpcContext) => PipelineOperationRpcPort) {
  return [
    defineMethod({
      name: PIPELINE_OPERATION_METHOD.list,
      params: PipelineOperationDiscoveryParams,
      permission: 'host-admin',
      handler: async (params, ctx) => {
        const manifests = await port(ctx).list(params)
        return {
          apiVersion: 3 as const,
          capabilities: manifests.length ? PIPELINE_OPERATION_CAPABILITY : {},
          manifests
        }
      }
    }),
    defineMethod({
      name: PIPELINE_OPERATION_METHOD.receipt,
      params: PipelineOperationReceiptParams,
      permission: 'host-admin',
      handler: async (params, ctx) => projectReceipt(await port(ctx).receipt(params))
    }),
    defineMethod({
      name: PIPELINE_OPERATION_METHOD.reconcile,
      params: PipelineOperationReconcileParams,
      permission: 'host-admin',
      handler: async (params, ctx) => projectReceipt(await port(ctx).reconcile(params))
    })
  ] as const
}
