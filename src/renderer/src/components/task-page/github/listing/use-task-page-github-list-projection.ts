import type { TaskPageGroups } from '../../task-page-groups'
import { useCallback, useMemo } from 'react'
import { useGitHubTaskItems } from '@/lib/work-items/github/useGitHubTaskItems'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import { taskPageGitHubItemKey } from '@/store/github/task-records/task-page-github-work-item-mutation-keys'
import { deriveAdvertisedTotalPages } from '../../../../../../shared/work-items/work-item-empty-page'
import {
  GITHUB_SEARCH_RESULT_WINDOW,
  hasRepoWithFullPage
} from '../../../../../../shared/work-items/work-item-pagination'
import { GITHUB_PR_TASK_GRID_CLASS, GITHUB_TASK_GRID_CLASS } from '../../task-page-source-context'
import { useTaskPageGitHubListPending } from './use-task-page-github-list-pending'
import { useTaskPagePRCheckHydration } from '../pull-requests/use-task-page-pr-check-hydration'
export function useTaskPageGitHubListProjection(
  groups: Pick<
    TaskPageGroups,
    | 'repoCatalog'
    | 'repoScope'
    | 'sourceState'
    | 'resumeState'
    | 'githubModeState'
    | 'githubSearch'
    | 'githubPages'
    | 'githubLoad'
    | 'githubCache'
    | 'githubSources'
    | 'githubMutations'
  >
) {
  const {
    githubPerRepoPageLimit,
    pages,
    incompletePages,
    currentPage,
    countedTotalPages,
    provenPageLimit
  } = groups.githubPages
  const { tasksFiltering } = groups.githubLoad
  const { perRepoSourceState } = groups.githubSources
  const { activeGithubTaskKind, githubWorkItemMutation } = groups.githubMutations
  // Why: defense-in-depth — keep stale cache rows from leaking across the issue/PR split tabs.
  const applyTypeFilter = useCallback(
    (items: GitHubWorkItem[]) => {
      return items.filter((item) => {
        return activeGithubTaskKind === 'prs' ? item.type === 'pr' : item.type === 'issue'
      })
    },
    [activeGithubTaskKind]
  )
  const rawCurrentPageItems = useMemo(() => pages[currentPage] ?? [], [pages, currentPage])
  const currentPageItems = useGitHubTaskItems(rawCurrentPageItems)
  const typeFilteredCurrentPageItems = useMemo(
    () => applyTypeFilter(currentPageItems),
    [applyTypeFilter, currentPageItems]
  )
  // Retain membership-exit rows for rollback/cursors while sticky and pending hides remove them from display.
  const filteredWorkItems = useMemo(
    () =>
      typeFilteredCurrentPageItems.filter(
        (workItem) =>
          !githubWorkItemMutation.softHiddenItemKeys.has(
            taskPageGitHubItemKey(workItem.repoId, workItem.id)
          )
      ),
    [githubWorkItemMutation.softHiddenItemKeys, typeFilteredCurrentPageItems]
  )
  const softHiddenVisibleCount = useMemo(
    () => typeFilteredCurrentPageItems.length - filteredWorkItems.length,
    [filteredWorkItems.length, typeFilteredCurrentPageItems.length]
  )
  const githubListPending = useTaskPageGitHubListPending(groups)
  const showGitHubTaskSkeletons =
    tasksFiltering || (githubListPending && filteredWorkItems.length === 0)
  const loadedGitHubAuthorLogins = useMemo(() => {
    const seen = new Set<string>()
    const logins: string[] = []
    for (const page of pages) {
      if (!page) {
        continue
      }
      for (const item of page) {
        if (
          !item.author ||
          (activeGithubTaskKind === 'prs' ? item.type !== 'pr' : item.type !== 'issue')
        ) {
          continue
        }
        const key = item.author.toLowerCase()
        if (seen.has(key)) {
          continue
        }
        seen.add(key)
        logins.push(item.author)
      }
    }
    return logins
  }, [activeGithubTaskKind, pages])
  const primaryGithubFilterSlug = useMemo(() => {
    for (const state of perRepoSourceState) {
      const source = activeGithubTaskKind === 'prs' ? state.sources?.prs : state.sources?.issues
      if (source) {
        return source
      }
    }
    return null
  }, [activeGithubTaskKind, perRepoSourceState])
  const showPRManagementColumns = activeGithubTaskKind === 'prs'
  const githubTaskGridClass = showPRManagementColumns
    ? GITHUB_PR_TASK_GRID_CLASS
    : GITHUB_TASK_GRID_CLASS
  const ensurePRChecksLoaded = useTaskPagePRCheckHydration(
    groups,
    filteredWorkItems,
    showPRManagementColumns
  )
  let loadedPages = 1
  for (let index = 0; index < pages.length; index += 1) {
    if (pages[index] !== null && !incompletePages.has(index)) {
      loadedPages = index + 1
    }
  }
  const lastReachablePage = Math.max(currentPage, loadedPages - 1)
  // A full healthy repo can offer a next-page probe even while another repo is offline.
  const mayHaveUncountedPage =
    (lastReachablePage + 1) * githubPerRepoPageLimit < GITHUB_SEARCH_RESULT_WINDOW &&
    hasRepoWithFullPage(
      (pages[lastReachablePage] ?? []).map((item) => item.repoId),
      githubPerRepoPageLimit
    )
  const totalPages = deriveAdvertisedTotalPages({
    loadedPages,
    countedTotalPages,
    fallbackTotalPages: mayHaveUncountedPage ? lastReachablePage + 2 : loadedPages,
    provenPageLimit
  })

  return {
    filteredWorkItems,
    softHiddenVisibleCount,
    githubListPending,
    showGitHubTaskSkeletons,
    loadedGitHubAuthorLogins,
    primaryGithubFilterSlug,
    showPRManagementColumns,
    githubTaskGridClass,
    ensurePRChecksLoaded,
    totalPages: Math.max(currentPage + 1, totalPages)
  }
}
