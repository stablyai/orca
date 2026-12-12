import type { TaskPageComposerActionsModel } from './use-task-page-composer-actions'
import '../github-item-dialog/load-item-details/work-item-details-cache'
import PullRequestPage from '@/components/pull-request-page/page/surface'
import GitHubItemDialog from '@/components/github-item-dialog/open-dialog/github-item-dialog'
import { useTranslate } from '@/i18n/use-translate'
import { CnbTaskDetail } from './cnb/CnbTaskDetail'
import { CnbProjectSource } from './cnb/CnbProjectSource'
import ProjectViewWrapper from '@/components/github-project/ProjectViewWrapper'
import { TaskPageGitHubList } from './github/listing/List'
import { TaskPageGitLabTodoList } from './gitlab/TodoList'
import { TaskPageGitLabItemList } from './gitlab/ItemList'
import { TaskPageJiraContent } from './jira/Content'
export function TaskPageContent({
  model
}: {
  model: TaskPageComposerActionsModel
}): React.JSX.Element | null {
  const t = useTranslate()
  const {
    repoSelection,
    taskSource,
    githubMode,
    gitlabView,
    dialogInitialTab,
    dialogWorkItem,
    dialogRepoPath,
    dialogSourceContext,
    accountBackedTaskSourceHostId,
    setDialogWorkItem,
    handleDialogReviewRequestsChange,
    closeTaskDetailPage,
    handleUseWorkItem
  } = model
  const target = model.pageData.openCnbDetail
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
  ) : taskSource === 'github' && githubMode === 'project' && !target ? (
    <div className="mt-3 flex min-h-0 min-w-0 max-h-full flex-col overflow-hidden rounded-md border border-border/50 bg-muted/50 shadow-sm">
      <CnbProjectSource
        onBrowse={() => {
          model.setForgeSource('cnb')
          model.setGithubMode('items')
          model.setTaskResumeState({ githubMode: 'items' })
          model.handleSelectGithubTaskKind('issues')
        }}
      />
      <ProjectViewWrapper
        selectedRepoIds={repoSelection}
        sourceHostId={accountBackedTaskSourceHostId}
      />
    </div>
  ) : taskSource === 'github' ? (
    // Join the table shell to the filter chrome without a doubled seam.
    <>
      <div className={target ? 'hidden' : 'contents'}>
        <TaskPageGitHubList model={model} />
      </div>
      {target && (
        <CnbTaskDetail
          key={`${target.repo}/${target.kind}/${target.item.number}`}
          {...target}
          onClose={closeTaskDetailPage}
        />
      )}
    </>
  ) : taskSource === 'gitlab' && gitlabView === 'todos' ? (
    <TaskPageGitLabTodoList model={model} />
  ) : taskSource === 'gitlab' ? (
    <TaskPageGitLabItemList model={model} />
  ) : (
    <TaskPageJiraContent model={model} />
  )
}
