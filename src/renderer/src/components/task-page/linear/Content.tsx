import type { TaskPageGroups } from '../task-page-groups'
import LinearIssueWorkspace from '@/components/task-page/linear/issue-workspace/LinearIssueWorkspace'
import { LoaderCircle } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { TaskPageLinearProjectOverview } from './projects/ProjectOverview'
import { TaskPageLinearProjectList } from './projects/ProjectList'
import { TaskPageLinearCustomViewList } from './views/CustomViewList'
import { TaskPageLinearCustomViewProjects } from './views/CustomViewProjects'
import { TaskPageLinearIssueList, type TaskPageLinearIssueListGroups } from './issues/IssueList'
import { LinearIcon } from '@/components/icons/LinearIcon'
import { LINEAR_AUTHENTICATION_ERROR } from '#shared/secure-storage/integration-credential-errors'
export type TaskPageLinearContentGroups = Pick<
  TaskPageGroups,
  | 'providerStatus'
  | 'accountScope'
  | 'sourceState'
  | 'detailPage'
  | 'linearProjectList'
  | 'linearNavigation'
  | 'connectDialogs'
> &
  TaskPageLinearIssueListGroups

export function TaskPageLinearContent({
  groups
}: {
  groups: TaskPageLinearContentGroups
}): React.JSX.Element | null {
  const t = useTranslate()
  const { linearStatusReady, linearConnected, linearStatus } = groups.providerStatus
  const { linearWorkspaces, selectedLinearWorkspaceId } = groups.accountScope
  const { taskSource } = groups.sourceState
  const { closeTaskDetailPage } = groups.detailPage
  const { selectedLinearIssue, linearDetailSourceContext, openRelatedLinearIssue } =
    groups.linearDetail
  const { linearMode } = groups.linearView
  const { selectedLinearProject, linearProjectTab } = groups.linearProject
  const { selectedLinearCustomView } = groups.linearCustomViews
  const { activeLinearIssueContextLabel } = groups.activeLinearList
  const { setLinearConnectOpen } = groups.connectDialogs
  const { handleUseLinearItem } = groups.composerActions
  // In 'all', a workspace that still works keeps its rows.
  const linearRefused =
    linearStatus.credentialError === LINEAR_AUTHENTICATION_ERROR &&
    (selectedLinearWorkspaceId !== 'all' ||
      linearWorkspaces.every((workspace) => workspace.credentialError))
  return taskSource === 'linear' && selectedLinearIssue ? (
    <LinearIssueWorkspace
      issue={selectedLinearIssue}
      variant="page"
      backLabel={
        activeLinearIssueContextLabel ?? t('taskProviders.linear.listLabel', 'Linear list')
      }
      onUse={(issue) => handleUseLinearItem(issue, linearDetailSourceContext)}
      onOpenIssue={openRelatedLinearIssue}
      onClose={closeTaskDetailPage}
      sourceContext={linearDetailSourceContext}
    />
  ) : !linearStatusReady ? (
    <div className="mt-4 flex items-center justify-center py-14">
      <LoaderCircle className="size-5 animate-spin text-muted-foreground" />
    </div>
  ) : !linearConnected || linearRefused ? (
    <div className="mt-4 flex flex-col items-center justify-center rounded-md border border-border/50 bg-muted/50 px-6 py-14 text-center shadow-sm">
      <LinearIcon className="mb-4 size-8 text-muted-foreground/60" />
      <p className="text-base font-medium text-foreground">
        {t('auto.components.TaskPage.6d56559467', 'Connect your Linear account')}
      </p>
      <p className="mt-2 max-w-sm text-sm text-muted-foreground">
        {t(
          'auto.components.TaskPage.228b25028f',
          'Browse and start work on your assigned Linear issues directly from here.'
        )}
      </p>
      <Button
        className="mt-5"
        onClick={() => {
          setLinearConnectOpen(true)
        }}
      >
        {t('auto.components.TaskPage.851017590d', 'Add Linear access')}
      </Button>
    </div>
  ) : selectedLinearProject && linearProjectTab === 'overview' ? (
    <TaskPageLinearProjectOverview groups={groups} />
  ) : linearMode === 'projects' && !selectedLinearProject ? (
    <TaskPageLinearProjectList groups={groups} />
  ) : linearMode === 'views' && !selectedLinearCustomView ? (
    <TaskPageLinearCustomViewList groups={groups} />
  ) : selectedLinearCustomView?.model === 'project' && !selectedLinearProject ? (
    <TaskPageLinearCustomViewProjects groups={groups} />
  ) : (
    <TaskPageLinearIssueList groups={groups} />
  )
}
