import type { PRCheckDetail } from '#shared/github/checks/check-types'
import { classifyCheckOutcome } from '#shared/source-control/checks/provider-check-summary'

/** Failed, waiting for approval, running, cancelled, unresolved, skipped. */
function attentionRank(check: PRCheckDetail): number {
  if (check.conclusion === 'action_required') {
    return 1
  }
  if (check.conclusion === 'cancelled') {
    return 3
  }
  if (check.conclusion === 'skipped') {
    return 5
  }
  const outcome = classifyCheckOutcome(check)
  return outcome === 'failed' ? 0 : outcome === 'pending' ? 2 : 4
}

/** Only a real success folds away; every other check stays in sight. */
export function splitPassedChecks<Row extends { check: PRCheckDetail }>(
  rows: readonly Row[]
): { attention: Row[]; passed: Row[] } {
  return {
    attention: rows
      .filter((row) => row.check.conclusion !== 'success')
      .sort((a, b) => attentionRank(a.check) - attentionRank(b.check)),
    passed: rows.filter((row) => row.check.conclusion === 'success')
  }
}
