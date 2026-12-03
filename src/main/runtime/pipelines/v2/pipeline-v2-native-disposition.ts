import type { PipelineV2Command } from '../../../../shared/pipelines/v2/pipeline-v2-mutations'
import type { PipelineV2Invocation } from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'

export type PipelineV2DispatchSettlement =
  | 'pending'
  | 'reported'
  | 'interrupted'
  | 'stopped'
  | 'failed'
  | 'circuit_broken'
  | 'superseded'
  | 'unknown'

export function pipelineV2SettlementHold(
  settlement: PipelineV2DispatchSettlement
): string | undefined {
  switch (settlement) {
    case 'unknown':
      return 'pipeline_native_settlement_unconfirmed'
    case 'circuit_broken':
      return 'pipeline_native_dispatch_circuit_broken'
    case 'superseded':
      return 'pipeline_native_dispatch_superseded'
    case 'failed':
    case 'interrupted':
    case 'pending':
    case 'reported':
    case 'stopped':
      return undefined
  }
}

export function pipelineV2DispatchSettlementCommand(
  invocation: PipelineV2Invocation,
  settlement: PipelineV2DispatchSettlement
): Extract<PipelineV2Command, { kind: 'settle' | 'interrupted' }> | undefined {
  const invocationId = invocation.id
  switch (settlement) {
    case 'pending':
    case 'unknown':
    case 'circuit_broken':
    case 'superseded':
      return undefined
    case 'reported':
      return { kind: invocation.state === 'submitted' ? 'settle' : 'interrupted', invocationId }
    case 'failed':
      return { kind: 'interrupted', invocationId, reason: 'pipeline_native_report_failed' }
    case 'stopped':
    case 'interrupted':
      return {
        kind: 'interrupted',
        invocationId,
        reason:
          settlement === 'stopped'
            ? 'pipeline_native_dispatch_stopped'
            : 'pipeline_native_dispatch_interrupted'
      }
  }
}
