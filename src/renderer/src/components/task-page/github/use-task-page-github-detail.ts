import type { TaskPageGitHubListStateModel } from './listing/use-task-page-github-list-state'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getWorkItemRepo } from '@/lib/work-items/work-item-repo-row'
import { githubTaskBinding } from '@/lib/work-items/github/github-task-observation'
import { useState, useMemo, useLayoutEffect, useCallback, useEffect } from 'react'
import type { ItemDialogTab } from '@/components/github/github-work-item-identity'
import { stripRepoQualifiers } from '../../../../../shared/work-items/task-query'
import { createTaskPageDialogWorkItemReader } from '@/components/task-page/task-page-dialog-work-item'
import { useTaskPageWorkItemsCacheSelection } from './cache/use-task-page-work-items-cache-selection'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { GitLabWorkItem } from '../../../../../shared/gitlab/gitlab-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { getTaskPageRepoSourceContext } from '../../../lib/work-items/task-repo-source-context'
import { startGitHubListScrollRestore } from './listing/task-page-github-list-scroll-restore'
import { appStoreActions } from '@/store/actions'
import { isGitHubItemOpenActFor } from '@/lib/work-items/github/github-item-open-act'

function getTaskPageScrollTop(
  scrollRef: React.RefObject<HTMLElement | null>,
  fallback: number
): number {
  return scrollRef.current?.scrollTop ?? fallback
}

export function resolveGitLabDialogRepo(
  repos: readonly Repo[],
  item: GitLabWorkItem | null
): Repo | null {
  return item ? (getWorkItemRepo(repos, item) ?? null) : null
}

type TaskPageGitHubDetailInput = Pick<
  TaskPageGitHubListStateModel,
  | 'pageData'
  | 'openTaskPage'
  | 'repos'
  | 'selectedRepos'
  | 'setGithubMode'
  | 'gitlabDialogItem'
  | 'appliedTaskSearch'
  | 'githubPerRepoPageLimit'
  | 'githubResumeContextKey'
  | 'pages'
  | 'currentPage'
  | 'currentPageRef'
  | 'githubListScrollRef'
  | 'githubListScrollTopRef'
  | 'pendingGithubScrollRestoreRef'
  | 'githubListRestoreWriteRef'
  | 'taskListPositionRef'
>

export function useTaskPageGitHubDetail<Model extends TaskPageGitHubDetailInput>(model: Model) {
  const {
    pageData,
    openTaskPage,
    repos,
    selectedRepos,
    setGithubMode,
    gitlabDialogItem,
    appliedTaskSearch,
    githubPerRepoPageLimit,
    githubResumeContextKey,
    pages,
    currentPage,
    currentPageRef,
    githubListScrollRef,
    githubListScrollTopRef,
    pendingGithubScrollRestoreRef,
    githubListRestoreWriteRef,
    taskListPositionRef
  } = model
  const githubTaskDrawerWorkItem = useAppStoreKey('githubTaskDrawerWorkItem')
  const setGithubTaskDrawerWorkItem = appStoreActions.setGithubTaskDrawerWorkItem
  const [dialogInitialTab, setDialogInitialTab] = useState<ItemDialogTab>('conversation')
  const dialogWorkItemKey = useMemo(
    () =>
      githubTaskDrawerWorkItem
        ? {
            id: githubTaskDrawerWorkItem.id,
            repoId: githubTaskDrawerWorkItem.repoId,
            url: githubTaskDrawerWorkItem.url,
            repoHostId: githubTaskDrawerWorkItem.repoHostId
          }
        : null,
    [githubTaskDrawerWorkItem]
  )
  const appliedWorkItemsCacheQuery = useMemo(
    () => stripRepoQualifiers(appliedTaskSearch.trim()),
    [appliedTaskSearch]
  )
  const { selectedWorkItemsCacheEntries, sourceDisplayWorkItemsCacheEntries } =
    useTaskPageWorkItemsCacheSelection(
      selectedRepos,
      githubPerRepoPageLimit,
      appliedWorkItemsCacheQuery
    )

  const drawerRepo = dialogWorkItemKey ? getWorkItemRepo(repos, dialogWorkItemKey) : undefined
  const dialogBinding = drawerRepo && githubTaskBinding(drawerRepo)
  // Keep cache patches in the clicked conversation when origin and upstream share an issue number.
  const readDialogWorkItem = useMemo(
    () => createTaskPageDialogWorkItemReader(dialogWorkItemKey, dialogBinding),
    [dialogWorkItemKey, dialogBinding]
  )
  const cachedDialogWorkItem = useAppStoreKey('workItemsCache', (workItemsCache) =>
    readDialogWorkItem(workItemsCache)
  )
  const dialogWorkItem = dialogWorkItemKey
    ? (cachedDialogWorkItem ?? githubTaskDrawerWorkItem)
    : null
  useLayoutEffect(() => {
    const target = pendingGithubScrollRestoreRef.current
    if (target === null || !githubListScrollRef.current || !pages[currentPage]) {
      return
    }
    return startGitHubListScrollRestore({
      target,
      scrollElementRef: githubListScrollRef,
      pendingRestoreRef: pendingGithubScrollRestoreRef,
      restoreWriteRef: githubListRestoreWriteRef,
      onScrollTopApplied: (scrollTop) => {
        githubListScrollTopRef.current = scrollTop
        taskListPositionRef.current = {
          contextKey: githubResumeContextKey,
          page: currentPage,
          scrollTop
        }
      }
    })
  }, [
    currentPage,
    dialogWorkItem,
    githubListRestoreWriteRef,
    githubListScrollRef,
    githubListScrollTopRef,
    githubResumeContextKey,
    pages,
    pendingGithubScrollRestoreRef,
    taskListPositionRef
  ])
  const dialogRepo = dialogWorkItem ? getWorkItemRepo(repos, dialogWorkItem) : undefined
  const dialogRepoPath = dialogRepo?.path ?? null
  const dialogSourceContext = useMemo(() => {
    if (!dialogWorkItem) {
      return null
    }
    if (
      pageData.openGitHubSourceContext?.provider === 'github' &&
      pageData.openGitHubWorkItem?.id === dialogWorkItem.id &&
      pageData.openGitHubWorkItem.repoId === dialogWorkItem.repoId &&
      pageData.openGitHubWorkItem.repoHostId === dialogWorkItem.repoHostId
    ) {
      return pageData.openGitHubSourceContext
    }
    return getTaskPageRepoSourceContext(dialogRepo, 'github')
  }, [dialogRepo, dialogWorkItem, pageData.openGitHubSourceContext, pageData.openGitHubWorkItem])
  // The act reaches pageData a commit before the drawer item follows it; only its own item may spend it (E9).
  const openAct = pageData.openGitHubOpenAct
  const dialogOpenAct =
    openAct && dialogWorkItem && isGitHubItemOpenActFor(openAct, dialogWorkItem)
      ? openAct
      : undefined
  const gitlabDialogRepo = useMemo(
    () => resolveGitLabDialogRepo(repos, gitlabDialogItem),
    [gitlabDialogItem, repos]
  )
  const gitlabDialogSourceContext = useMemo(() => {
    if (!gitlabDialogItem) {
      return null
    }
    if (pageData.openGitLabSourceContext?.provider === 'gitlab') {
      return pageData.openGitLabSourceContext
    }
    return getTaskPageRepoSourceContext(gitlabDialogRepo, 'gitlab', gitlabDialogItem.projectRef)
  }, [gitlabDialogItem, gitlabDialogRepo, pageData.openGitLabSourceContext])
  const setDialogWorkItem = useCallback(
    (item: GitHubWorkItem | null, initialTab: ItemDialogTab = 'conversation') => {
      setDialogInitialTab(item ? initialTab : 'conversation')
      setGithubTaskDrawerWorkItem(item)
    },
    [setGithubTaskDrawerWorkItem]
  )
  useEffect(() => {
    if (!pageData.openGitHubWorkItem) {
      setDialogWorkItem(null)
      return
    }
    setGithubMode('items')
    setDialogWorkItem(pageData.openGitHubWorkItem, pageData.openGitHubInitialTab)
  }, [pageData.openGitHubInitialTab, pageData.openGitHubWorkItem, setDialogWorkItem, setGithubMode])
  const openGitHubDetailPage = useCallback(
    (item: GitHubWorkItem, initialTab: ItemDialogTab = 'conversation') => {
      const scrollTop = getTaskPageScrollTop(githubListScrollRef, githubListScrollTopRef.current)
      githubListScrollTopRef.current = scrollTop
      pendingGithubScrollRestoreRef.current = scrollTop
      taskListPositionRef.current = {
        contextKey: githubResumeContextKey,
        page: currentPageRef.current,
        scrollTop
      }
      useAppStore.getState().setTaskListPosition(taskListPositionRef.current)
      openTaskPage(
        {
          taskSource: 'github',
          preselectedRepoId: item.repoId,
          openGitHubWorkItem: item,
          openGitHubSourceContext: getTaskPageRepoSourceContext(
            getWorkItemRepo(repos, item),
            'github'
          ),
          openGitHubInitialTab: initialTab
        },
        {
          recordTasksInteraction: false,
          inPage: true
        }
      )
    },
    [
      currentPageRef,
      githubListScrollRef,
      githubListScrollTopRef,
      githubResumeContextKey,
      openTaskPage,
      pendingGithubScrollRestoreRef,
      repos,
      taskListPositionRef
    ]
  )
  const openGitLabDetailPage = useCallback(
    (item: GitLabWorkItem) => {
      openTaskPage(
        {
          taskSource: 'gitlab',
          preselectedRepoId: item.repoId,
          openGitLabWorkItem: item,
          openGitLabSourceContext: getTaskPageRepoSourceContext(
            getWorkItemRepo(repos, item),
            'gitlab',
            item.projectRef
          )
        },
        {
          recordTasksInteraction: false,
          inPage: true
        }
      )
    },
    [openTaskPage, repos]
  )
  const closeGitLabDialog = useCallback(() => {
    useAppStore.setState((s) => ({
      taskPageData: {
        ...s.taskPageData,
        replaceRepoSelection: undefined,
        openGitLabWorkItem: undefined,
        openGitLabSourceContext: undefined
      }
    }))
  }, [])
  return Object.assign(model, {
    githubTaskDrawerWorkItem,
    setGithubTaskDrawerWorkItem,
    dialogInitialTab,
    setDialogInitialTab,
    dialogWorkItemKey,
    appliedWorkItemsCacheQuery,
    selectedWorkItemsCacheEntries,
    sourceDisplayWorkItemsCacheEntries,
    cachedDialogWorkItem,
    dialogWorkItem,
    dialogRepoPath,
    dialogSourceContext,
    dialogOpenAct,
    gitlabDialogRepo,
    gitlabDialogSourceContext,
    setDialogWorkItem,
    openGitHubDetailPage,
    openGitLabDetailPage,
    closeGitLabDialog
  })
}
export type TaskPageGitHubDetailModel = ReturnType<
  typeof useTaskPageGitHubDetail<TaskPageGitHubListStateModel>
>
