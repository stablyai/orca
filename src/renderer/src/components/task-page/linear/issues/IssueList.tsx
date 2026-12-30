import type { TaskPageGroups } from '../../task-page-groups'
import { TaskPageLinearIssueToolbar } from './IssueToolbar'
import { TaskPageLinearIssueBoard, type TaskPageLinearIssueBoardGroups } from './IssueBoard'
import { LinearCollectionNotice } from '@/components/task-page/linear/projects/linear-project-view-surfaces'
export type TaskPageLinearIssueListGroups = Pick<
  TaskPageGroups,
  'listOptions' | 'linearProject' | 'linearCustomViews'
> &
  TaskPageLinearIssueBoardGroups

export function TaskPageLinearIssueList({
  groups
}: {
  groups: TaskPageLinearIssueListGroups
}): React.JSX.Element | null {
  const { selectedLinearProject, linearProjectTab } = groups.linearProject
  const { selectedLinearCustomView } = groups.linearCustomViews
  const {
    activeLinearIssues,
    activeLinearIssueLoading,
    activeLinearIssueError,
    activeLinearIssueHasMore,
    activeLinearIssueCanRequestMore
  } = groups.activeLinearList
  return (
    <div className="flex min-h-0 max-h-full flex-col overflow-hidden bg-background">
      <TaskPageLinearIssueToolbar groups={groups} />

      <TaskPageLinearIssueBoard groups={groups} />
      <LinearCollectionNotice
        // Why: past the list cap or after an error nothing more loads, so the cut is stated instead of silent.
        hasMore={
          activeLinearIssueHasMore &&
          !activeLinearIssueLoading &&
          (!activeLinearIssueCanRequestMore || Boolean(activeLinearIssueError))
        }
        count={activeLinearIssues.length}
        kind={
          selectedLinearProject && linearProjectTab === 'issues'
            ? 'projectIssues'
            : selectedLinearCustomView?.model === 'issue'
              ? 'viewIssues'
              : 'issues'
        }
      />
    </div>
  )
}
