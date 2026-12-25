import React from 'react'
import { GitHubUserAvatar } from '@/components/github/github-user-avatar'
import type { GitHubWorkItem } from '../../../../shared/github/work-items/work-item-types'
import { formatUiRelativeTimeFromDate } from '@/i18n/relative-time-format'
import { getTaskPageGitHubWorkItemStateLabel } from '@/components/task-page/github/listing/task-page-github-work-item-status'
import type { Translate } from '@/i18n/use-translate'

export function formatRelativeTime(input: string, intlLocale?: string): string {
  return formatUiRelativeTimeFromDate(input, undefined, intlLocale)
}

export function getStateLabel(item: GitHubWorkItem, t?: Translate): string {
  return getTaskPageGitHubWorkItemStateLabel(item, t)
}
export function ReviewerAvatar({
  login,
  avatarUrl
}: {
  login: string
  avatarUrl: string
}): React.JSX.Element {
  return <GitHubUserAvatar login={login} avatarUrl={avatarUrl} title={login} className="size-6" />
}
