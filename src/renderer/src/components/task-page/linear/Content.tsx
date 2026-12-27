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
import { ClaudeLinearConnect } from './ClaudeLinearConnect'
import { openLinearSettings } from '@/components/integrations/task-trackers/open-linear-settings'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { LinearIcon } from '@/components/icons/LinearIcon'
export type TaskPageLinearContentGroups = Pick<
  TaskPageGroups,
  | 'providerStatus'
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
  const { connectionChoice } = useAppStoreKey('linearStatus')
  const { linearStatusReady, linearConnected } = groups.providerStatus
  const { taskSource } = groups.sourceState
  const { closeTaskDetailPage } = groups.detailPage
  const { selectedLinearIssue, linearDetailSourceContext, openRelatedLinearIssue } =
    groups.linearDetail
  const { linearMode } = groups.linearView
  const { selectedLinearProject, linearProjectTab } = groups.linearProject
  const { selectedLinearCustomView } = groups.linearCustomViews
  const { activeLinearIssueContextLabel } = groups.activeLinearList
  const { setLinearConnectOpen } = groups.connectDialogs
  const { handleUseLinearItem, handleLinearAccessConnected } = groups.composerActions
  return taskSource === 'linear' && selectedLinearIssue ? (
    <LinearIssueWorkspace
      issue={selectedLinearIssue}
      variant="page"
      backLabel={
        activeLinearIssueContextLabel ?? t('taskProviders.linear.listLabel', 'Linear list')
      }
      onUse={handleUseLinearItem}
      onOpenIssue={openRelatedLinearIssue}
      onClose={closeTaskDetailPage}
      sourceContext={linearDetailSourceContext}
    />
  ) : !linearStatusReady ? (
    <div className="mt-4 flex items-center justify-center py-14">
      <LoaderCircle className="size-5 animate-spin text-muted-foreground" />
    </div>
  ) : !linearConnected ? (
    <div className="mt-4 flex flex-col items-center justify-center rounded-md border border-border/50 bg-muted/50 px-6 py-14 text-center shadow-sm">
      <LinearIcon className="mb-4 size-8 text-muted-foreground/60" />
      <p className="text-base font-medium text-foreground">
        {connectionChoice === 'claude'
          ? t('taskProviders.linear.claudeNotConnected', 'Claude is not connected to Linear')
          : t('auto.components.TaskPage.6d56559467', 'Connect your Linear account')}
      </p>
      <p className="mt-2 max-w-sm text-sm text-muted-foreground">
        {t(
          'auto.components.TaskPage.228b25028f',
          'Browse and start work on your assigned Linear issues directly from here.'
        )}
      </p>
      {connectionChoice === 'claude' ? null : (
        <Button
          className="mt-5"
          onClick={() => {
            setLinearConnectOpen(true)
          }}
        >
          {t('auto.components.TaskPage.851017590d', 'Add Linear access')}
        </Button>
      )}
      {/* COMPAT(linear-connection-choice): undefined on older hosts, which cannot connect this way. */}
      {connectionChoice === null || connectionChoice === 'claude' ? (
        <ClaudeLinearConnect onConnected={handleLinearAccessConnected} />
      ) : null}
      {connectionChoice ? (
        <Button
          variant="link"
          size="sm"
          className="mt-3"
          onClick={() => openLinearSettings(groups.sourceHosts.linearTaskSourceContext)}
        >
          {t('taskProviders.linear.changeConnection', 'Change in Settings')}
        </Button>
      ) : null}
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
