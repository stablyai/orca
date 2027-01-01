import type { PRCheckDetail } from '#shared/github/checks/check-types'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export type CheckStatusLike = {
  gitlabAllowedFailure?: boolean
  status: PRCheckDetail['status'] | (string & {}) | null | undefined
  conclusion: PRCheckDetail['conclusion'] | (string & {}) | null | undefined
}

export function getCheckStatusLabel(check: CheckStatusLike, t: Translate = translate): string {
  if (check.gitlabAllowedFailure === true && check.conclusion === 'neutral') {
    return t('checks.gitlabAllowedFailure', 'Allowed to fail')
  }
  const conclusion = check.conclusion ?? 'pending'
  switch (conclusion) {
    case 'success':
      return t('auto.components.editor.CheckRunDetailsPanel.8f2d0f5a91', 'Passed')
    case 'failure':
      return t('auto.components.editor.CheckRunDetailsPanel.4c8e1b2d73', 'Failed')
    case 'cancelled':
      return t('auto.components.editor.CheckRunDetailsPanel.91a4c7e2b0', 'Cancelled')
    case 'timed_out':
      return t('auto.components.editor.CheckRunDetailsPanel.2f6d8a1c45', 'Timed out')
    case 'action_required':
      return t('auto.components.editor.CheckRunDetailsPanel.actionRequired', 'Action required')
    case 'skipped':
      return t('auto.components.editor.CheckRunDetailsPanel.7b3e9d4f12', 'Skipped')
    case 'neutral':
      return t('auto.components.editor.CheckRunDetailsPanel.5a1c8e3d67', 'Neutral')
    case 'pending':
      return t('auto.components.editor.CheckRunDetailsPanel.3d9f2b8e14', 'Pending')
    default:
      return isFailureState(conclusion)
        ? t('auto.components.editor.CheckRunDetailsPanel.4c8e1b2d73', 'Failed')
        : t('auto.components.editor.CheckRunDetailsPanel.3d9f2b8e14', 'Pending')
  }
}

export function isFailureState(state: string | null | undefined): boolean {
  return (
    state === 'failure' ||
    state === 'failed' ||
    state === 'action_required' ||
    state === 'cancelled' ||
    state === 'stale' ||
    state === 'startup_failure' ||
    state === 'timed_out'
  )
}
