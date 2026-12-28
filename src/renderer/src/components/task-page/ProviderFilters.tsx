import type { TaskPageGroups } from './task-page-groups'
import { isPluginTaskSourceId } from '#shared/work-items/task-providers'
import { TaskPageLinearFilters } from './linear/Filters'
import { TaskPageJiraFilters } from './jira/Filters'
import { TaskPageGitLabFilters } from './gitlab/Filters'
import { TaskPageListBands } from './ListBands'
import { TaskPageRepositoryScope } from './RepositoryScope'
export function TaskPageProviderFilters({
  groups
}: {
  groups: TaskPageGroups
}): React.JSX.Element | null {
  const { linearConnected, jiraConnected } = groups.providerStatus
  const { taskSource } = groups.sourceState
  return isPluginTaskSourceId(taskSource) ? (
    <TaskPageListBands groups={groups} scope={<TaskPageRepositoryScope groups={groups} />} />
  ) : taskSource === 'linear' && linearConnected ? (
    <TaskPageLinearFilters groups={groups} />
  ) : taskSource === 'jira' && jiraConnected ? (
    <TaskPageJiraFilters groups={groups} />
  ) : taskSource === 'gitlab' ? (
    <TaskPageGitLabFilters groups={groups} />
  ) : (
    <TaskPageListBands groups={groups} />
  )
}
