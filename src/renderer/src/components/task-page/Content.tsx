import type { TaskPageGroups } from './task-page-groups'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useCnbInstalled } from '@/lib/work-items/cnb/use-cnb-installed'
import { CnbTaskDetail } from './cnb/CnbTaskDetail'
import { CnbProjectSource } from './cnb/CnbProjectSource'
import '../github-item-dialog/load-item-details/work-item-details-cache'
import PullRequestPage from '@/components/pull-request-page/page/surface'
import GitHubItemDialog from '@/components/github-item-dialog/open-dialog/github-item-dialog'
import { useTranslate } from '@/i18n/use-translate'
import ProjectViewWrapper from '@/components/github-project/ProjectViewWrapper'
import { TaskPageGitHubList } from './github/listing/List'
import { TaskPageGitLabTodoList } from './gitlab/TodoList'
import { TaskPageGitLabItemList } from './gitlab/ItemList'
import { TaskPageJiraContent } from './jira/Content'
export function TaskPageContent({ groups }: { groups: TaskPageGroups }): React.JSX.Element | null {
  const t = useTranslate()
  const { repoSelection } = groups.repoScope
  const { taskSource } = groups.sourceState
  const { accountBackedTaskSourceHostId } = groups.sourceHosts
  const { githubMode } = groups.githubModeState
  const { gitlabView } = groups.gitlabPage
  const {
    dialogInitialTab,
    dialogWorkItem,
    dialogRepoPath,
    dialogSourceContext,
    dialogOpenAct,
    setDialogWorkItem
  } = groups.codeHostDetail
  const { handleDialogReviewRequestsChange } = groups.githubSources
  const { closeTaskDetailPage } = groups.detailPage
  const { handleUseWorkItem } = groups.workspaceActions
  const { openCnbDetail } = groups.taskPage.pageData
  const forgeSource = useAppStoreKey('taskForgeSource')
  const hasCnb = useCnbInstalled()
  return taskSource === 'github' && dialogWorkItem ? (
    dialogWorkItem.type === 'pr' ? (
      <PullRequestPage
        workItem={dialogWorkItem}
        initialTab={dialogInitialTab}
        repoPath={dialogRepoPath}
        repoId={dialogWorkItem.repoId}
        sourceContext={dialogSourceContext}
        backLabel={t('auto.components.TaskPage.backToPullRequests', 'Pull requests')}
        onUse={(item) => {
          setDialogWorkItem(null)
          handleUseWorkItem(item)
        }}
        onReviewRequestsChange={handleDialogReviewRequestsChange}
        onClose={closeTaskDetailPage}
      />
    ) : (
      <GitHubItemDialog
        workItem={dialogWorkItem}
        openAct={dialogOpenAct}
        initialTab={dialogInitialTab}
        repoPath={dialogRepoPath}
        repoId={dialogWorkItem.repoId}
        sourceContext={dialogSourceContext}
        backLabel={t('auto.components.TaskPage.backToGitHubList', 'GitHub list')}
        onUse={(item) => {
          setDialogWorkItem(null)
          handleUseWorkItem(item)
        }}
        onReviewRequestsChange={handleDialogReviewRequestsChange}
        onClose={closeTaskDetailPage}
      />
    )
  ) : taskSource === 'github' && githubMode === 'project' ? (
    <div className="mt-3 flex min-h-0 min-w-0 max-h-full flex-col overflow-hidden rounded-md border border-border/50 bg-muted/50 shadow-sm">
      {hasCnb && forgeSource === 'cnb' ? (
        <CnbProjectSource
          onBrowse={() => {
            appStoreActions.setTaskForgeSource('cnb')
            groups.githubModeState.setGithubMode('items')
          }}
        />
      ) : (
        <ProjectViewWrapper
          selectedRepoIds={repoSelection}
          sourceHostId={accountBackedTaskSourceHostId}
        />
      )}
    </div>
  ) : taskSource === 'github' ? (
    // Join the table shell to the filter chrome without a doubled seam.
    <>
      <div className={openCnbDetail ? 'hidden' : 'contents'}>
        <TaskPageGitHubList groups={groups} />
      </div>
      {openCnbDetail && (
        <CnbTaskDetail
          key={`${openCnbDetail.repo}/${openCnbDetail.kind}/${openCnbDetail.item.number}`}
          {...openCnbDetail}
          onClose={closeTaskDetailPage}
        />
      )}
    </>
  ) : taskSource === 'gitlab' && gitlabView === 'todos' ? (
    <TaskPageGitLabTodoList groups={groups} />
  ) : taskSource === 'gitlab' ? (
    <TaskPageGitLabItemList groups={groups} />
  ) : (
    <TaskPageJiraContent groups={groups} />
  )
}
