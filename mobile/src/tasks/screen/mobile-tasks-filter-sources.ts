import { isJiraAccessRefused } from '#shared/jira/jira-site-access'
import type { TaskProvider } from '#shared/work-items/task-providers'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { PROVIDER_LABELS } from '../task-list/mobile-task-view-options'
import type { TaskBoard } from './mobile-tasks-filter-selection'

/** Sources the computer's Tasks settings show that still need connecting, or connecting again. */
export function connectableTaskSources(model: ConnectionPresentationModel): TaskProvider[] {
  const {
    connectedSources,
    githubNeedsSetup,
    gitlabMissing,
    jiraConnection,
    linearNeedsReconnect,
    visibleProviders
  } = model
  return [
    ...(githubNeedsSetup ? (['github'] as const) : []),
    ...visibleProviders.filter(
      (source) =>
        !connectedSources.includes(source) ||
        (source === 'linear' && linearNeedsReconnect) ||
        (source === 'jira' && isJiraAccessRefused(jiraConnection.sites, jiraConnection.selection))
    ),
    ...(gitlabMissing ? (['gitlab'] as const) : [])
  ]
}

export function taskBoards(
  model: ConnectionPresentationModel
): { value: TaskBoard; label: string }[] {
  const { connectedSources, t } = model
  return [
    ...(connectedSources.includes('github')
      ? [{ value: 'github' as const, label: t('tasks.boards.githubProjects', 'GitHub Projects') }]
      : []),
    ...(connectedSources.includes('linear')
      ? [{ value: 'linear' as const, label: PROVIDER_LABELS.linear }]
      : [])
  ]
}
