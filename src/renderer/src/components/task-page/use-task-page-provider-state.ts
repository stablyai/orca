import type { TaskPageGroups } from './task-page-groups'
import { useRef, useState, useEffect, useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { resolveVisibleTaskProvider } from '../../../../shared/work-items/task-providers'
import type {
  GitLabTaskFilter,
  GitLabIssueFilter
} from '@/components/task-page/task-page-localized-options'
import type {
  GitLabMRInvolvement,
  GitLabWorkItem,
  GitLabTodo
} from '../../../../shared/gitlab/gitlab-types'
import type { GitLabPartialFailure } from './gitlab/merge-gitlab-task-rows'
import { getRepoBackedTaskEmptyState } from './task-page-empty-state'
import { isGitLabIssueFilter, isGitLabMRFilter } from './task-page-source-context'
import { useTaskSearchDebouncedApply } from './use-task-search-debounced-apply'
import {
  loadGitLabTaskView,
  saveGitLabTaskView,
  type GitLabTaskView
} from './gitlab/gitlab-task-view-storage'
export function useTaskPageProviderState(
  groups: Pick<TaskPageGroups, 'taskPage' | 'repoScope' | 'listOptions' | 'sourceState'>
) {
  const t = useTranslate()
  const { settings, pageData } = groups.taskPage
  const { primaryRepo, selectedRepos } = groups.repoScope
  const { visibleTaskProviders } = groups.listOptions
  const { preferredTaskSource, taskSource, setTaskSource } = groups.sourceState
  const taskSourceManuallyChangedRef = useRef(false)
  const lastPageTaskSourceRef = useRef(pageData.taskSource)
  const taskResumeAppliedRef = useRef(false)
  const githubSearchPersistReadyRef = useRef(false)
  const linearSearchPersistReadyRef = useRef(false)
  const linearViewPersistReadyRef = useRef(false)
  const jiraSearchPersistReadyRef = useRef(false)
  const [taskResumeApplied, setTaskResumeApplied] = useState(false)

  // Sidebar source clicks change pageData after mount; synchronize beyond useState’s initial value.
  useEffect(() => {
    const pageTaskSourceChanged = lastPageTaskSourceRef.current !== pageData.taskSource
    lastPageTaskSourceRef.current = pageData.taskSource
    if (pageData.taskSource) {
      if (pageTaskSourceChanged) {
        taskSourceManuallyChangedRef.current = false
      } else if (taskSourceManuallyChangedRef.current) {
        return
      }
      setTaskSource(resolveVisibleTaskProvider(pageData.taskSource, visibleTaskProviders))
    }
  }, [pageData.taskSource, visibleTaskProviders, setTaskSource])
  useEffect(() => {
    if (taskSourceManuallyChangedRef.current) {
      return
    }
    // Why: GitLab/Linear availability hydrates after mount; restore the saved default once its provider check proves it can be shown.
    if (visibleTaskProviders.includes(preferredTaskSource) && taskSource !== preferredTaskSource) {
      setTaskSource(preferredTaskSource)
    }
  }, [preferredTaskSource, taskSource, visibleTaskProviders, setTaskSource])
  useEffect(() => {
    if (!visibleTaskProviders.includes(taskSource)) {
      setTaskSource(resolveVisibleTaskProvider(settings?.defaultTaskSource, visibleTaskProviders))
    }
  }, [settings?.defaultTaskSource, taskSource, visibleTaskProviders, setTaskSource])

  const projectModeVisible = taskSource === 'github'
  const [githubMode, setGithubMode] = useState<'items' | 'project'>('items')

  // Like Linear, fetch GitLab directly for the primary repo without GitHub’s workItemsCache/aggregation path.
  // Seed from the saved view so the first list request already carries it.
  const [savedGitlabTaskView] = useState(loadGitLabTaskView)
  const [gitlabFilter, setGitlabFilter] = useState<GitLabTaskFilter | GitLabIssueFilter>(
    savedGitlabTaskView.filter
  )
  const [gitlabMRInvolvement, setGitlabMRInvolvement] = useState<GitLabMRInvolvement | null>(
    savedGitlabTaskView.mrInvolvement
  )
  const [gitlabSearchInput, setGitlabSearchInput] = useState('')
  const [appliedGitlabSearch, setAppliedGitlabSearch] = useState('')
  // GitLab search is not restored on a later visit, so there is no resume state to wait for.
  useTaskSearchDebouncedApply(gitlabSearchInput, true, setAppliedGitlabSearch)
  const [gitlabItems, setGitlabItems] = useState<GitLabWorkItem[]>([])
  const [gitlabListQueryKey, setGitlabListQueryKey] = useState<string | null>(null)
  const [gitlabLoading, setGitlabLoading] = useState(false)
  const [gitlabError, setGitlabError] = useState<string | null>(null)
  const [gitlabPartialFailure, setGitlabPartialFailure] = useState<GitLabPartialFailure | null>(
    null
  )
  // `user` counts the user's Refresh, which may start stopped WSL distros; `itemsChanged` never does.
  const [gitlabReloads, setGitlabReloads] = useState<{
    user: number
    itemsChanged: number
    changedRepos?: ReadonlyMap<string, number>
  }>({
    user: 0,
    itemsChanged: 0
  })
  const gitlabDialogItem = pageData.openGitLabWorkItem ?? null

  const [gitlabView, setGitlabView] = useState<GitLabTaskView>(savedGitlabTaskView.view)
  const gitlabTodosRepoKey = primaryRepo?.path
    ? JSON.stringify([primaryRepo.id, getRepoExecutionHostId(primaryRepo), primaryRepo.path])
    : null
  const [gitlabTodosState, setGitlabTodosState] = useState<{
    repoKey: string
    todos: GitLabTodo[]
    loading: boolean
    error: string | null
  } | null>(null)
  // Hide the old host's links in the first render, before the new request starts.
  const currentTodos = gitlabTodosState?.repoKey === gitlabTodosRepoKey ? gitlabTodosState : null
  const gitlabEmptyState = useMemo(
    () =>
      getRepoBackedTaskEmptyState(
        {
          provider: 'gitlab',
          selectedRepoCount: selectedRepos.length,
          gitlabView
        },
        t
      ),
    [gitlabView, selectedRepos.length, t]
  )
  const gitlabFilterIsValid =
    gitlabView === 'issues'
      ? isGitLabIssueFilter(gitlabFilter)
      : gitlabView === 'mrs'
        ? isGitLabMRFilter(gitlabFilter)
        : true
  const activeGitlabFilter = gitlabFilterIsValid ? gitlabFilter : 'opened'
  // Why: Issues and MRs expose different filter sets; repair before commit so fetch effects never run glab with a stale filter from the other view.
  if (!gitlabFilterIsValid) {
    setGitlabFilter('opened')
  }
  const persistedGitlabTaskViewRef = useRef(savedGitlabTaskView)
  useEffect(() => {
    // Compare values: StrictMode replays mount effects, so a first-run flag would still write.
    const persisted = persistedGitlabTaskViewRef.current
    if (
      persisted.view === gitlabView &&
      persisted.filter === activeGitlabFilter &&
      persisted.mrInvolvement === gitlabMRInvolvement
    ) {
      return
    }
    const next = {
      view: gitlabView,
      filter: activeGitlabFilter,
      mrInvolvement: gitlabMRInvolvement
    }
    persistedGitlabTaskViewRef.current = next
    saveGitLabTaskView(next)
  }, [activeGitlabFilter, gitlabMRInvolvement, gitlabView])
  const displayedGitLabItems = useMemo(() => {
    if (gitlabView === 'issues') {
      return gitlabItems.filter((item) => item.type === 'issue')
    }
    if (gitlabView === 'mrs') {
      return gitlabItems.filter((item) => item.type === 'mr')
    }
    return gitlabItems
  }, [gitlabItems, gitlabView])
  return {
    resumeState: {
      taskSourceManuallyChangedRef,
      taskResumeAppliedRef,
      githubSearchPersistReadyRef,
      linearSearchPersistReadyRef,
      linearViewPersistReadyRef,
      jiraSearchPersistReadyRef,
      taskResumeApplied,
      setTaskResumeApplied
    },
    githubModeState: { projectModeVisible, githubMode, setGithubMode },
    gitlabFetch: {
      gitlabItems,
      setGitlabItems,
      gitlabListQueryKey,
      setGitlabListQueryKey,
      gitlabLoading,
      setGitlabLoading,
      gitlabError,
      setGitlabError,
      gitlabPartialFailure,
      setGitlabPartialFailure,
      displayedGitLabItems
    },
    gitlabTodoList: {
      gitlabTodosRepoKey,
      setGitlabTodosState,
      gitlabTodos: currentTodos?.todos ?? [],
      gitlabTodosLoading:
        taskSource === 'gitlab' &&
        gitlabView === 'todos' &&
        gitlabTodosRepoKey !== null &&
        (currentTodos?.loading ?? true),
      gitlabTodosError: currentTodos?.error ?? null
    },
    gitlabPage: {
      setGitlabFilter,
      gitlabMRInvolvement,
      setGitlabMRInvolvement,
      gitlabReloads,
      setGitlabReloads,
      gitlabDialogItem,
      gitlabView,
      setGitlabView,
      gitlabEmptyState,
      activeGitlabFilter,
      gitlabSearchInput,
      setGitlabSearchInput,
      appliedGitlabSearch,
      setAppliedGitlabSearch
    }
  }
}

/** Raw fetch state; views read the settled `gitlabList` instead. */
export type TaskPageGitLabFetch = ReturnType<typeof useTaskPageProviderState>['gitlabFetch']
