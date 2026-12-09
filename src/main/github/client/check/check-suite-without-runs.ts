/** A suite waiting for approval reads as a blocker, tagged so it is never taken for a real check. */
export const PENDING_APPROVAL_ROLLUP_ROW = {
  status: 'COMPLETED',
  conclusion: 'ACTION_REQUIRED',
  pendingApproval: true
} as const

export type SuiteWithoutRunsInput = {
  status?: unknown
  conclusion?: unknown
  checkRunsCount?: unknown
}

export type SuiteWithoutRunsRollupRow = {
  status: 'COMPLETED'
  conclusion: 'ACTION_REQUIRED' | 'FAILURE' | 'STARTUP_FAILURE'
  pendingApproval?: true
}

export function isPendingApprovalSuiteWithoutRuns(conclusion: unknown, hasRuns: boolean): boolean {
  return (
    typeof conclusion === 'string' && conclusion.toLowerCase() === 'action_required' && !hasRuns
  )
}

export function isFailedSuiteWithoutRuns(
  status: unknown,
  conclusion: unknown,
  checkRunsCount: unknown,
  hasRuns: boolean
): boolean {
  if (hasRuns || checkRunsCount !== 0) {
    return false
  }
  if (typeof status !== 'string' || status.toLowerCase() !== 'completed') {
    return false
  }
  if (typeof conclusion !== 'string') {
    return false
  }
  const normalized = conclusion.toLowerCase()
  return normalized === 'failure' || normalized === 'startup_failure'
}

export function getSuiteWithoutRunsDetailConclusion(
  suite: SuiteWithoutRunsInput,
  hasRuns: boolean
): 'action_required' | 'failure' | null {
  if (isPendingApprovalSuiteWithoutRuns(suite.conclusion, hasRuns)) {
    return 'action_required'
  }
  if (isFailedSuiteWithoutRuns(suite.status, suite.conclusion, suite.checkRunsCount, hasRuns)) {
    return 'failure'
  }
  return null
}

export function suiteWithoutRunsRollupRow(
  suite: SuiteWithoutRunsInput,
  hasRuns: boolean
): SuiteWithoutRunsRollupRow | null {
  if (isPendingApprovalSuiteWithoutRuns(suite.conclusion, hasRuns)) {
    return { ...PENDING_APPROVAL_ROLLUP_ROW }
  }
  if (isFailedSuiteWithoutRuns(suite.status, suite.conclusion, suite.checkRunsCount, hasRuns)) {
    return {
      status: 'COMPLETED',
      conclusion:
        String(suite.conclusion).toLowerCase() === 'startup_failure' ? 'STARTUP_FAILURE' : 'FAILURE'
    }
  }
  return null
}
