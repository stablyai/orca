import { useMemo, useState } from 'react'
import { CircleDot, Github, Gitlab, GitPullRequest, LoaderCircle, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { useActiveRepo } from '@/store/repos/use-repository-catalog'
import { JiraIcon } from '@/components/icons/JiraIcon'
import { getTaskPageRepoSourceContext } from '@/lib/work-items/task-repo-source-context'
import { getJiraPresets } from '@/components/task-page/task-page-localized-options'
import { getWorkItemRepo } from '@/lib/work-items/work-item-repo-row'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import {
  openComposerForGitHubWorkItem,
  openComposerForGitLabWorkItem,
  openComposerForJiraIssue
} from '@/components/task-page/work-item-workspace-composer'
import type { GitHubWorkItem } from '../../../../shared/github/work-items/work-item-types'
import type { GitLabWorkItem } from '../../../../shared/gitlab/gitlab-types'
import type { JiraIssue } from '../../../../shared/jira/jira-types'
import { getQuickTasksRepos } from './quick-tasks-repos'
import { QuickTaskRow, QuickTasksSection, QuickTasksToggle } from './QuickTasksList'
import { useQuickTasks, type QuickTasksJiraPreset, type QuickTasksKind } from './use-quick-tasks'

const QUICK_TASKS_JIRA_PRESETS: readonly QuickTasksJiraPreset[] = ['assigned', 'reported', 'all']

function isQuickTasksJiraPreset(value: string): value is QuickTasksJiraPreset {
  return QUICK_TASKS_JIRA_PRESETS.some((preset) => preset === value)
}

export default function QuickTasksPanel({
  isVisible = true
}: {
  isVisible?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const activeWorkspaceKey = useAppStoreFields(
    ['activeWorkspaceKey', 'activeWorktreeId'],
    (s) => s.activeWorkspaceKey ?? s.activeWorktreeId
  )
  const activeRepo = useActiveRepo()
  const folderWorkspaces = useAppStoreKey('folderWorkspaces')
  const projectGroups = useAppStoreKey('projectGroups')
  const repos = useAppStoreKey('repos')
  const openModal = appStoreActions.openModal
  const openTaskPage = appStoreActions.openTaskPage
  const [refreshNonce, setRefreshNonce] = useState(0)
  const [githubKind, setGithubKind] = useState<QuickTasksKind>('issues')
  const [gitlabKind, setGitlabKind] = useState<QuickTasksKind>('issues')
  const [jiraPreset, setJiraPreset] = useState<QuickTasksJiraPreset>('assigned')

  const taskRepos = useMemo(
    () =>
      getQuickTasksRepos({
        activeWorkspaceKey,
        activeRepo,
        folderWorkspaces,
        projectGroups,
        repos
      }),
    [activeRepo, activeWorkspaceKey, folderWorkspaces, projectGroups, repos]
  )
  const { checking, github, gitlab, jira } = useQuickTasks({
    repos: taskRepos,
    githubKind,
    gitlabKind,
    jiraPreset,
    isVisible,
    refreshNonce
  })
  const issuesLabel = t('auto.components.rightSidebar.QuickTasksPanel.issues', 'Issues')
  const emptyIssuesLabel = t(
    'auto.components.rightSidebar.QuickTasksPanel.empty',
    'No open issues.'
  )
  const jiraPresetOptions = getJiraPresets().flatMap((preset) =>
    isQuickTasksJiraPreset(preset.id) ? [{ value: preset.id, label: preset.label }] : []
  )
  const showRepoName = taskRepos.length > 1
  const repoName = (repoId: string | undefined): string | null =>
    showRepoName && repoId
      ? (taskRepos.find((repo) => repo.id === repoId)?.displayName ?? null)
      : null

  const openGitHubItem = (item: GitHubWorkItem): void => {
    openTaskPage({
      taskSource: 'github',
      preselectedRepoId: item.repoId,
      openGitHubWorkItem: item,
      openGitHubSourceContext: getTaskPageRepoSourceContext(getWorkItemRepo(repos, item), 'github')
    })
  }
  const openGitLabItem = (item: GitLabWorkItem): void => {
    openTaskPage({
      taskSource: 'gitlab',
      preselectedRepoId: item.repoId,
      openGitLabWorkItem: item,
      openGitLabSourceContext: getTaskPageRepoSourceContext(
        getWorkItemRepo(repos, item),
        'gitlab',
        item.projectRef
      )
    })
  }
  const openJiraIssue = (issue: JiraIssue): void => {
    openTaskPage({ taskSource: 'jira', openJiraIssue: issue })
  }

  // Why: Jira is account-scoped, so it still has tasks to show without a git workspace.
  if (taskRepos.length === 0 && !jira.enabled) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-center text-sm text-muted-foreground">
        {t(
          'auto.components.rightSidebar.QuickTasksPanel.noRepos',
          'Open a git workspace to see its tasks here.'
        )}
      </div>
    )
  }

  const anyEnabled = github.enabled || gitlab.enabled || jira.enabled
  const noSource = !checking && !anyEnabled

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <div className="flex items-center justify-end gap-2 border-b border-border px-4 py-1">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={t('auto.components.rightSidebar.QuickTasksPanel.refresh', 'Refresh')}
              onClick={() => setRefreshNonce((value) => value + 1)}
            >
              <RefreshCw />
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {t('auto.components.rightSidebar.QuickTasksPanel.refresh', 'Refresh')}
          </TooltipContent>
        </Tooltip>
      </div>

      <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto">
        {checking && !anyEnabled ? (
          <div className="flex justify-center py-10">
            <LoaderCircle className="size-5 animate-spin text-muted-foreground" />
          </div>
        ) : noSource ? (
          <div className="p-6 text-center text-sm text-muted-foreground">
            {t(
              'auto.components.rightSidebar.QuickTasksPanel.noSource',
              'Sign in to GitHub, GitLab or Jira to see this project’s tasks.'
            )}
          </div>
        ) : null}

        {github.enabled ? (
          <QuickTasksSection
            icon={<Github className="size-3.5" />}
            label={t('auto.components.TaskPage.acef77f7ca', 'GitHub')}
            loading={github.loading}
            failed={github.failed}
            count={github.items.length}
            emptyLabel={
              githubKind === 'issues'
                ? emptyIssuesLabel
                : t(
                    'auto.components.rightSidebar.QuickTasksPanel.emptyPullRequests',
                    'No open pull requests.'
                  )
            }
            toggle={
              <QuickTasksToggle
                value={githubKind}
                onChange={setGithubKind}
                options={[
                  { value: 'issues', label: issuesLabel },
                  {
                    value: 'reviews',
                    label: t('auto.components.rightSidebar.QuickTasksPanel.pullRequests', 'PRs')
                  }
                ]}
              />
            }
          >
            {github.items.map((item) => (
              <QuickTaskRow
                key={`${item.repoId}:${item.id}`}
                icon={
                  item.type === 'pr' ? (
                    <GitPullRequest className="size-3.5" />
                  ) : (
                    <CircleDot className="size-3.5" />
                  )
                }
                reference={`#${item.number}`}
                title={item.title}
                repoName={repoName(item.repoId)}
                onOpen={() => openGitHubItem(item)}
                onCreateWorkspace={() => openComposerForGitHubWorkItem(repos, openModal, item)}
                onOpenExternal={(event) => openAppHttpLink(item.url, { event })}
              />
            ))}
          </QuickTasksSection>
        ) : null}

        {gitlab.enabled ? (
          <QuickTasksSection
            icon={<Gitlab className="size-3.5" />}
            label={t('auto.components.TaskPage.11a828abf8', 'GitLab')}
            loading={gitlab.loading}
            failed={gitlab.failed}
            count={gitlab.items.length}
            emptyLabel={
              gitlabKind === 'issues'
                ? emptyIssuesLabel
                : t(
                    'auto.components.rightSidebar.QuickTasksPanel.emptyReviews',
                    'No open merge requests.'
                  )
            }
            toggle={
              <QuickTasksToggle
                value={gitlabKind}
                onChange={setGitlabKind}
                options={[
                  { value: 'issues', label: issuesLabel },
                  {
                    value: 'reviews',
                    label: t('auto.components.rightSidebar.QuickTasksPanel.mergeRequests', 'MRs')
                  }
                ]}
              />
            }
          >
            {gitlab.items.map((item) => (
              <QuickTaskRow
                key={`${item.repoId}:${item.id}`}
                icon={
                  item.type === 'mr' ? (
                    <GitPullRequest className="size-3.5" />
                  ) : (
                    <CircleDot className="size-3.5" />
                  )
                }
                reference={`${item.type === 'mr' ? '!' : '#'}${item.number}`}
                title={item.title}
                repoName={repoName(item.repoId)}
                onOpen={() => openGitLabItem(item)}
                onCreateWorkspace={() => openComposerForGitLabWorkItem(repos, openModal, item)}
                onOpenExternal={(event) => openAppHttpLink(item.url, { event })}
              />
            ))}
          </QuickTasksSection>
        ) : null}

        {jira.enabled ? (
          <QuickTasksSection
            icon={<JiraIcon className="size-3.5" />}
            label={t('auto.components.TaskPage.9cd11ba218', 'Jira')}
            loading={jira.loading}
            failed={jira.failed}
            count={jira.items.length}
            emptyLabel={t(
              'auto.components.rightSidebar.QuickTasksPanel.emptyJira',
              'No matching issues.'
            )}
            toggle={
              <QuickTasksToggle
                value={jiraPreset}
                onChange={setJiraPreset}
                options={jiraPresetOptions}
              />
            }
          >
            {jira.items.map((issue) => (
              <QuickTaskRow
                key={`${issue.siteId ?? ''}:${issue.key}`}
                icon={<CircleDot className="size-3.5" />}
                reference={issue.key}
                title={issue.title}
                repoName={null}
                onOpen={() => openJiraIssue(issue)}
                onCreateWorkspace={() =>
                  openComposerForJiraIssue(openModal, issue, taskRepos[0]?.id)
                }
                onOpenExternal={(event) => openAppHttpLink(issue.url, { event })}
              />
            ))}
          </QuickTasksSection>
        ) : null}
      </div>
    </div>
  )
}
