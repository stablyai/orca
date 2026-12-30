import type { TaskPageGroups } from './task-page-groups'
import { TaskPageLinearFilters } from './linear/Filters'
import { TaskPageJiraFilters } from './jira/Filters'
import { TaskPageGitLabFilters } from './gitlab/Filters'
import { TaskPageMatterFilters } from './matter/Filters'
import { TaskPageListBands } from './ListBands'
export function TaskPageProviderFilters({
  groups
}: {
  groups: TaskPageGroups
}): React.JSX.Element | null {
  const { linearConnected, jiraConnected } = groups.providerStatus
  const { taskSource } = groups.sourceState
  return taskSource === 'linear' && linearConnected ? (
    <TaskPageLinearFilters groups={groups} />
  ) : taskSource === 'jira' && jiraConnected ? (
    <TaskPageJiraFilters groups={groups} />
  ) : taskSource === 'gitlab' ? (
    <TaskPageGitLabFilters groups={groups} />
  ) : taskSource === 'matter' ? (
    <TaskPageMatterFilters groups={groups} />
  ) : (
    <TaskPageListBands groups={groups} />
  )
}
