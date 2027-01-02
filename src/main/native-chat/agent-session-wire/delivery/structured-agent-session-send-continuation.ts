import type { StructuredSendAdmissionParams } from './structured-agent-session-send-admission'

/** The turn a usage-limit or failed-turn resend continues, and how that turn ended. */
export function sendContinuationFields(
  params: Pick<
    StructuredSendAdmissionParams,
    | 'usageLimitContinuationOfTurnItemId'
    | 'failedTurnContinuationOfTurnItemId'
    | 'failedTurnStopped'
  >
) {
  if (params.usageLimitContinuationOfTurnItemId !== undefined) {
    return { continuationOfTurnItemId: params.usageLimitContinuationOfTurnItemId }
  }
  if (params.failedTurnContinuationOfTurnItemId !== undefined) {
    return {
      continuationOfTurnItemId: params.failedTurnContinuationOfTurnItemId,
      continuationMode: params.failedTurnStopped
        ? ('stopped-turn' as const)
        : ('failed-turn' as const)
    }
  }
  return {}
}
