import 'react'

import type { ProviderCheckSummary } from '#shared/github/pull-requests/pull-request-types'
import type { CheckPresentationOutcome } from '#shared/source-control/checks/provider-check-summary'

import { countsFromSummary, getCheckCountChips } from '@/components/github/pr-check-counts'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export function pendingActionLabel(
  outcome: CheckPresentationOutcome | undefined,
  summary: ProviderCheckSummary | undefined,
  t: Translate
): string | null {
  if (outcome !== 'pending' || !summary?.actionRequired || summary.scope) {
    return null
  }
  const counts = countsFromSummary(summary)
  if (
    !Number.isSafeInteger(counts.needsAction) ||
    counts.needsAction < 1 ||
    !Number.isSafeInteger(counts.pending) ||
    counts.pending < 0 ||
    counts.failing > 0
  ) {
    return null
  }
  if (counts.needsAction === 1 && counts.pending === 0) {
    return t('auto.components.editor.CheckRunDetailsPanel.actionRequired', 'Action required')
  }
  return getCheckCountChips(counts, t)
    .filter((chip) => chip.tone === 'action_required' || chip.tone === 'pending')
    .map((chip) => chip.label)
    .join(' · ')
}

export function checksLabel(status: CheckPresentationOutcome, t: Translate = translate): string {
  switch (status) {
    case 'success':
      return t('auto.components.sidebar.WorktreeCardHelpers.checksPassing', 'Passing')
    case 'failure':
      return t('auto.components.sidebar.WorktreeCardHelpers.checksFailing', 'Failing')
    case 'pending':
      return t('auto.components.sidebar.WorktreeCardHelpers.checksPending', 'Pending')
    case 'cancelled':
      return t('auto.components.editor.CheckRunDetailsPanel.91a4c7e2b0', 'Cancelled')
    case 'neutral':
    case 'none':
    case 'unknown':
      return ''
  }
}
