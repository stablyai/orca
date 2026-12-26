import type { TaskPageGroups } from './task-page-groups'
import { useRef, useState, useEffect, useMemo } from 'react'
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
import { getRepoBackedTaskEmptyState } from './task-page-empty-state'
import { isGitLabIssueFilter, isGitLabMRFilter } from './task-page-source-context'
import { useTaskSearchDebouncedApply } from './use-task-search-debounced-apply'
import {
  loadGitLabTaskView,
  saveGitLabTaskView,
  type GitLabTaskView
} from './gitlab/gitlab-view-storage'
export function useTaskPageProviderState(
  groups: Pick<TaskPageGroups, 'taskPage' | 'repoScope' | 'listOptions' | 'sourceState'>
) {
  const { settings, pageData } = groups.taskPage
  const { selectedRepos } = groups.repoScope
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
  // Restore synchronously so the first fetch uses the saved view, filters, and search.
  const [initialGitLabView] = useState(loadGitLabTaskView)
  const [gitlabView, setGitlabView] = useState<GitLabTaskView>(initialGitLabView.view)
  const [gitlabIssueFilter, setGitlabIssueFilter] = useState<GitLabIssueFilter>(
    initialGitLabView.issueFilter
  )
  const [gitlabMRFilter, setGitlabMRFilter] = useState<GitLabTaskFilter>(initialGitLabView.mrFilter)
  const [gitlabMRInvolvement, setGitlabMRInvolvement] = useState<GitLabMRInvolvement | null>(
    initialGitLabView.mrInvolvement
  )
  const [gitlabSearchInput, setGitlabSearchInput] = useState(initialGitLabView.search)
  const [appliedGitlabSearch, setAppliedGitlabSearch] = useState(initialGitLabView.search)
  useTaskSearchDebouncedApply(gitlabSearchInput, true, setAppliedGitlabSearch)
  const [gitlabItems, setGitlabItems] = useState<GitLabWorkItem[]>([])
  const [gitlabListQueryKey, setGitlabListQueryKey] = useState<string | null>(null)
  const [gitlabLoading, setGitlabLoading] = useState(false)
  const [gitlabError, setGitlabError] = useState<string | null>(null)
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

  const [gitlabTodos, setGitlabTodos] = useState<GitLabTodo[]>([])
  const [gitlabTodosLoading, setGitlabTodosLoading] = useState(false)
  const [gitlabTodosError, setGitlabTodosError] = useState<string | null>(null)
  const gitlabEmptyState = useMemo(
    () =>
      getRepoBackedTaskEmptyState({
        provider: 'gitlab',
        selectedRepoCount: selectedRepos.length,
        gitlabView
      }),
    [gitlabView, selectedRepos.length]
  )
  // Why: Issues and MRs expose different filter sets, so each view keeps its own filter across tab switches.
  const activeGitlabFilter =
    gitlabView === 'issues' ? gitlabIssueFilter : gitlabView === 'mrs' ? gitlabMRFilter : 'opened'
  const setGitlabFilter = (filter: GitLabTaskFilter | GitLabIssueFilter) => {
    if (gitlabView === 'issues') {
      if (isGitLabIssueFilter(filter)) {
        setGitlabIssueFilter(filter)
      }
    } else if (gitlabView === 'mrs' && isGitLabMRFilter(filter)) {
      setGitlabMRFilter(filter)
    }
  }
  useEffect(() => {
    saveGitLabTaskView({
      view: gitlabView,
      issueFilter: gitlabIssueFilter,
      mrFilter: gitlabMRFilter,
      mrInvolvement: gitlabMRInvolvement,
      search: appliedGitlabSearch.trim()
    })
  }, [appliedGitlabSearch, gitlabIssueFilter, gitlabMRFilter, gitlabMRInvolvement, gitlabView])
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
      displayedGitLabItems
    },
    gitlabTodoList: {
      gitlabTodos,
      setGitlabTodos,
      gitlabTodosLoading,
      setGitlabTodosLoading,
      gitlabTodosError,
      setGitlabTodosError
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
