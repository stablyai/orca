import type { TaskPageComposerActionsModel } from './use-task-page-composer-actions'
import { isPluginTaskSourceId } from '../../../../shared/work-items/task-providers'
import { TaskPageLinearFilters } from './linear/Filters'
import { TaskPageJiraFilters } from './jira/Filters'
import { TaskPageGitLabFilters } from './gitlab/Filters'
import { TaskPageListBands } from './ListBands'
import { TaskPageRepositoryScope } from './RepositoryScope'
export function TaskPageProviderFilters({
  model
}: {
  model: TaskPageComposerActionsModel
}): React.JSX.Element | null {
  const { linearConnected, jiraConnected, taskSource } = model
  return isPluginTaskSourceId(taskSource) ? (
    <TaskPageListBands model={model} scope={<TaskPageRepositoryScope model={model} />} />
  ) : taskSource === 'linear' && linearConnected ? (
    <TaskPageLinearFilters model={model} />
  ) : taskSource === 'jira' && jiraConnected ? (
    <TaskPageJiraFilters model={model} />
  ) : taskSource === 'gitlab' ? (
    <TaskPageGitLabFilters model={model} />
  ) : (
    <TaskPageListBands model={model} />
  )
}
