import type { JiraIssueFilter } from '../../../../../src/shared/jira/jira-types'
import type { Translate } from '../../../i18n/mobile-i18n'

export function jiraFilterLabel(t: Translate, filter: JiraIssueFilter): string {
  switch (filter) {
    case 'assigned':
      return t('tasks.options.myIssues', 'My Issues')
    case 'reported':
      return t('tasks.jiraFilters.reported', 'Reported')
    case 'all':
      return t('tasks.options.all', 'All')
    case 'done':
      return t('worktree.workspaceStatus.done', 'Done')
  }
}

export function normalizeJiraFilter(value: unknown): JiraIssueFilter {
  return value === 'assigned' || value === 'reported' || value === 'done' || value === 'all'
    ? value
    : 'assigned'
}
