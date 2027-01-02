import type { PRCheckDetail } from '#shared/github/checks/check-types'
import type { PRState } from '#shared/github/pull-requests/pull-request-types'
import {
  getProviderChecksOutcome,
  summarizeProviderChecks
} from '#shared/source-control/checks/provider-check-summary'
import { getWorkflowJobIdentity } from '#shared/source-control/checks/workflow-job-identity'
import { prStateToken } from '../../status/pr-state-token'
import type { Translate } from '../../../../i18n/mobile-i18n'

// Pure RN-free checks/badge logic follows desktop merge-state and reviewer presenters.

// Return theme token names; components resolve colors so pure logic stays style-free.
export type MobileStatusToken =
  | 'statusGreen'
  | 'statusAmber'
  | 'statusRed'
  | 'statusPurple'
  | 'textSecondary'

type CheckOutcome = 'success' | 'pending' | 'failure' | 'neutral'
type CheckPresentationOutcome = CheckOutcome | 'cancelled'

export function checkOutcome(check: PRCheckDetail): CheckPresentationOutcome | 'none' {
  return getProviderChecksOutcome(summarizeProviderChecks([check]))
}

export function checkNeedsAction(check: PRCheckDetail): boolean {
  return check.conclusion === 'action_required'
}

export function checksNeedActionLabel(count: number, t: Translate): string {
  return count === 1
    ? t('pullRequest.checkStatus.checksNeedAction_one', '{{count}} check needs action', { count })
    : t('pullRequest.checkStatus.checksNeedAction_other', '{{count}} checks need action', { count })
}

type PRChecksSummary = {
  total: number
  passed: number
  pending: number
  failed: number
  cancelled: number
  outcome: CheckPresentationOutcome | 'none'
  label: string
}

export function summarizePRChecks(checks: readonly PRCheckDetail[], t: Translate): PRChecksSummary {
  if (checks.length === 0) {
    return {
      total: 0,
      passed: 0,
      pending: 0,
      failed: 0,
      cancelled: 0,
      outcome: 'none',
      label: t('pullRequest.prChecksPresentation.noChecks', 'No checks')
    }
  }
  // Counts and the worst-case rollup come from the shared summarizer; only the label wording is mobile's.
  const summary = summarizeProviderChecks(checks)
  const { total, passed, pending, neutral } = summary
  const cancelled = summary.cancelled ?? 0
  const failed = summary.failed - cancelled
  const outcome = getProviderChecksOutcome(summary)
  const parts: string[] = []
  if (failed > 0) {
    const count = failed
    parts.push(
      count === 1
        ? t('pullRequest.prChecksPresentation.failing_one', '{{count}} failing', { count })
        : t('pullRequest.prChecksPresentation.failing_other', '{{count}} failing', {
            count
          })
    )
  }
  if (cancelled > 0) {
    parts.push(`${cancelled} ${t('pullRequest.checkStatus.cancelled', 'Cancelled')}`)
  }
  if (pending > 0) {
    const count = pending
    parts.push(
      count === 1
        ? t('pullRequest.prChecksPresentation.pending_one', '{{count}} pending', { count })
        : t('pullRequest.prChecksPresentation.pending_other', '{{count}} pending', {
            count
          })
    )
  }
  if (passed > 0) {
    const count = passed
    parts.push(
      count === 1
        ? t('pullRequest.prChecksPresentation.passed_one', '{{count}} passed', { count })
        : t('pullRequest.prChecksPresentation.passed_other', '{{count}} passed', { count })
    )
  }
  if (neutral > 0) {
    const count = neutral
    parts.push(
      count === 1
        ? t('pullRequest.prChecksPresentation.neutral_one', '{{count}} neutral', { count })
        : t('pullRequest.prChecksPresentation.neutral_other', '{{count}} neutral', {
            count
          })
    )
  }
  return {
    total,
    passed,
    pending,
    failed,
    cancelled,
    outcome,
    label: parts.join(' · ')
  }
}

// Cache detail by numeric run/job id, falling back to name (unique per head), so re-expansion avoids refetch.
export function prCheckKey(check: PRCheckDetail): string {
  if (typeof check.gitlabJobId === 'number') {
    return `gitlab-job:${check.gitlabJobId}`
  }
  if (typeof check.checkRunId === 'number') {
    return `run:${check.checkRunId}`
  }
  if (typeof check.workflowRunId === 'number') {
    return getWorkflowJobIdentity(check)
  }
  return `name:${check.name}`
}

type PRStateBadge = {
  label: string
  token: MobileStatusToken
}

function prStateLabels(t: Translate): Record<PRState, string> {
  return {
    open: t('pullRequest.prChecksPresentation.stateOpen', 'Open'),
    merged: t('pullRequest.prChecksPresentation.stateMerged', 'Merged'),
    draft: t('pullRequest.prChecksPresentation.stateDraft', 'Draft'),
    closed: t('pullRequest.prChecksPresentation.stateClosed', 'Closed')
  }
}

// Use shared prStateToken so sidebar and workspace badge agree on merged/open/closed/draft colors.
export function prStateBadge(state: PRState, t: Translate): PRStateBadge {
  return { label: prStateLabels(t)[state] ?? state, token: prStateToken(state) }
}

const isPRState = (state: string): state is PRState =>
  state === 'open' || state === 'merged' || state === 'draft' || state === 'closed'

/** The state's word; one the host hasn't read stays as it came. */
export function prStateWord(state: string, t: Translate): string {
  return isPRState(state) ? prStateBadge(state, t).label : state
}

/** What a row's label says for its pull request. */
export function spokenPullRequest(
  { number, state }: { number: number; state: string },
  t: Translate
): string {
  const spoken = t('homeWorkspaces.simple.pullRequest', 'Pull request {{state}}', {
    state: prStateWord(state, t)
  })
  return `${spoken} #${number}`
}
