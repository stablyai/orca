import type { TaskProvider } from '../../../../src/shared/work-items/task-providers'
import type { Translate } from '../../i18n/mobile-i18n'
import type { TasksView, TaskState } from './task-view'

export const PROVIDER_LABELS: Record<TaskProvider, string> = {
  github: 'GitHub',
  gitlab: 'GitLab',
  linear: 'Linear',
  jira: 'Jira',
  'azure-devops': 'Azure DevOps'
}

/** A tab with nothing in it, said quietly. */
export function tasksEmptyLabel(t: Translate, view: TasksView, state: TaskState): string {
  switch (view) {
    case 'for-you':
      return t('tasks.taskViewOptions.nothingForYou', 'Nothing assigned to you')
    case 'issues':
      return state === 'open'
        ? t('tasks.taskViewOptions.noOpenIssues', 'No open issues')
        : t('tasks.taskViewOptions.noClosedIssues', 'No closed issues')
    case 'prs':
      return state === 'open'
        ? t('tasks.taskViewOptions.noOpenPullRequests', 'No open pull requests')
        : state === 'merged'
          ? t('tasks.taskViewOptions.noMergedPullRequests', 'No merged pull requests')
          : t('tasks.taskViewOptions.noClosedPullRequests', 'No closed pull requests')
    case 'board':
      return t('tasks.taskViewOptions.noLinearTasks', 'No Linear tasks')
  }
}
