import { classifyCheckOutcome } from '../../../../shared/source-control/checks/provider-check-summary'

/** A workflow can fail before creating jobs; its suite still blocks the head. */
export function isBlockingSuiteWithoutRuns(
  conclusion: unknown,
  hasRuns: boolean,
  reportedRunCount?: number
): boolean {
  if (hasRuns || typeof conclusion !== 'string') {
    return false
  }
  return (
    conclusion.toLowerCase() === 'action_required' ||
    // Rollups omit superseded jobs; only an explicit zero proves a job never represented this failure.
    (reportedRunCount === 0 &&
      classifyCheckOutcome({ status: 'completed', conclusion }) === 'failed')
  )
}

export function checkSuiteRollupRow(conclusion: string | null) {
  return {
    status: 'COMPLETED',
    conclusion,
    ...(conclusion?.toLowerCase() === 'action_required' ? { pendingApproval: true } : {})
  }
}
