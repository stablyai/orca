import { useQueryClient } from '@tanstack/react-query'
import { patchTaskHydration } from '../screen-state/task-queries'
import {
  applyEmptyPageClamp,
  applyWindowPageLimit,
  deriveAdvertisedTotalPages,
  resolveEmptyPageOutcome
} from '#shared/work-items/work-item-empty-page'
import { hasRepoWithFullPage } from '#shared/work-items/work-item-pagination'
import { translate } from '../../i18n/mobile-i18n'
import { loadErrorLine } from '../../components/feedback/load-error-description'
import type { TaskListLoadingModel } from './use-mobile-tasks-task-list-loading'
import { streamFailure } from './task-stream-failures'
import { githubRowsPerRepo } from './github-task-order'
import { readGitHubListsFresh } from './github-work-item-client-slots'
import { useCallback, useState } from 'react'
import { useAskedRefresh } from '../../components/list/use-asked-refresh'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import { buildPartialRepositoryNotice } from '../repositories/mobile-tasks-repository-presentation'
import { linearAccountConnect } from './mobile-task-list-operations'
import { TrackerAccountDestinationError, trackerAccountWriteClient } from './tracker-account-host'
import { failedWithConnection } from '../../transport/rpc/lost-reply'

export function useMobileTasksTaskPaginationActions(model: TaskListLoadingModel) {
  const {
    client,
    clientRef,
    connState,
    fetchGitHubItemsPage,
    firstPageIncompleteRepoIds,
    githubPages,
    githubPagesShifted,
    githubPaginationLoading,
    githubCountedTotalPages,
    hostCapabilities,
    hostId,
    linearAccountBindingRef,
    linearApiKeyDraft,
    linearConnectState,
    loadGenerationRef,
    pagesGenerationRef,
    loadLinearContext,
    loadTasks,
    loading,
    repoListReload,
    revalidating,
    selectedHostedRepos,
    setError,
    setGithubCountedTotalPages,
    setGithubPages,
    setGithubPagesShifted,
    setGithubPaginationLoading,
    setItems,
    setLinearApiKeyDraft,
    setLinearConnectError,
    setLinearConnectState,
    setLinearConnected,
    setRetryingGithubSourceRepoPaths,
    setShowFilterSheet,
    setShowLinearConnect,
    setVisibleProviders,
    taskUiReady,
    tasksSupported
  } = model
  const queryClient = useQueryClient()
  const connectLinearAccount = useCallback(async (): Promise<void> => {
    if (!client || connState !== 'connected' || !taskUiReady) {
      return
    }
    const apiKey = linearApiKeyDraft.trim()
    if (!apiKey || linearConnectState === 'connecting') {
      return
    }
    const binding = linearAccountBindingRef.current
    const isCurrent = () =>
      linearAccountBindingRef.current === binding && clientRef.current === client
    setLinearConnectState('connecting')
    setLinearConnectError('')
    try {
      const target = await trackerAccountWriteClient(linearAccountBindingRef, client, {
        pairedHostId: hostId,
        hostCapabilities
      })
      if (!isCurrent()) {
        return
      }
      const reply = await linearAccountConnect.request(target, { apiKey })
      if (!isCurrent()) {
        return
      }
      const result = linearAccountConnect.interpret(reply)
      if (result.ok === false) {
        throw new Error(
          result.error ??
            translate('tasks.listErrors.connectLinearFailed', 'Failed to connect Linear')
        )
      }
      linearAccountBindingRef.current = null
      setLinearApiKeyDraft('')
      setLinearConnectState('idle')
      setShowLinearConnect(false)
      setLinearConnected(true)
      patchTaskHydration(queryClient, hostId, (kept) => ({ ...kept, linearConnected: true }))
      setVisibleProviders((current) =>
        current.includes('linear') ? current : [...current, 'linear']
      )
      await loadLinearContext()
    } catch (err) {
      if (!isCurrent()) {
        return
      }
      if (err instanceof TrackerAccountDestinationError && err.requiresReopen) {
        linearAccountBindingRef.current = null
        setLinearApiKeyDraft('')
        setLinearConnectState('idle')
        setLinearConnectError('')
        setShowLinearConnect(false)
        setShowFilterSheet(false)
        setError(err.message)
        return
      }
      setLinearConnectState('error')
      setLinearConnectError(
        err instanceof Error
          ? loadErrorLine(err, translate)
          : translate('tasks.workspaceSshGate.connectionFailed', 'Connection failed')
      )
    }
  }, [
    client,
    clientRef,
    connState,
    hostCapabilities,
    hostId,
    linearAccountBindingRef,
    linearApiKeyDraft,
    linearConnectState,
    loadLinearContext,
    queryClient,
    setError,
    taskUiReady
  ])

  const retryGitHubIssueSourceFetch = useCallback(
    async (repoPath: string): Promise<void> => {
      setRetryingGithubSourceRepoPaths((current) => {
        const next = new Set(current)
        next.add(repoPath)
        return next
      })
      try {
        // Use authoritative refresh so retries reset rows, errors, counts and pagination together,
        // while scoping WSL wake permission only to the repo whose banner the user retried.
        await loadTasks({ silent: true, wakeWslDistro: { repoPath } })
      } finally {
        setRetryingGithubSourceRepoPaths((current) => {
          const next = new Set(current)
          next.delete(repoPath)
          return next
        })
      }
    },
    [loadTasks]
  )

  const [windowLimit, setWindowLimit] = useState<{ generation: number; pages: number } | null>(null)
  const provenPageLimit =
    windowLimit?.generation === pagesGenerationRef.current ? windowLimit.pages : null
  const githubTotalPages = deriveAdvertisedTotalPages({
    loadedPages: githubPages.length,
    countedTotalPages: githubCountedTotalPages,
    fallbackTotalPages: githubPages.length,
    provenPageLimit
  })
  const githubPerRepoLimit = githubRowsPerRepo(selectedHostedRepos.length)
  // One full per-repo page may have more; all-repo mode skips counts and relies on this to reach page two.
  const githubCanLoadUncountedNextPage =
    !githubCountedTotalPages &&
    (provenPageLimit === null || githubPages.length < provenPageLimit) &&
    hasRepoWithFullPage(
      (githubPages.at(-1) ?? []).map((item) => item.source.repoId),
      githubPerRepoLimit
    )
  // Pages kept or left from another filter stand in while a list loads; paging from them would mix old and new rows.
  // The end of this read, whatever the count said; Refresh starts a new read.
  const [stoppedAt, setStoppedAt] = useState<{ generation: number; page: number } | null>(null)
  const nextPageStopped =
    stoppedAt?.generation === pagesGenerationRef.current && stoppedAt.page <= githubPages.length
  // Page offsets depend on the repo count, so a retry must repeat the original request's repos.
  const [incompletePage, setIncompletePage] = useState<{
    generation: number
    page: number
    repos: RepoSummary[]
  } | null>(null)
  const retryRepos =
    !nextPageStopped &&
    incompletePage?.generation === pagesGenerationRef.current &&
    incompletePage.page === githubPages.length
      ? incompletePage.repos
      : null
  const githubCanRetryPage = !revalidating && !loading && retryRepos !== null
  const githubCanShowPagination =
    !revalidating &&
    !loading &&
    !nextPageStopped &&
    retryRepos === null &&
    (githubTotalPages > 1 || (githubPages.length > 0 && githubCanLoadUncountedNextPage))
  const handleGitHubPageChange = useCallback(
    async (targetPage: number, retry = false): Promise<void> => {
      const requestRepos = retryRepos ?? selectedHostedRepos
      if (
        !client ||
        !tasksSupported ||
        targetPage < 0 ||
        githubPaginationLoading ||
        revalidating ||
        loading ||
        requestRepos.length === 0 ||
        retry !== (retryRepos !== null)
      ) {
        return
      }
      // Pages only append: the list shows every page read so far and asks for the next at its end.
      if (targetPage !== githubPages.length) {
        return
      }
      // Any list reload supersedes this page; its rows must not enter the new selection/query/provider.
      const generation = loadGenerationRef.current
      const isCurrent = () =>
        loadGenerationRef.current === generation && clientRef.current === client
      // What is known about these pages' end outlives a re-read that keeps them.
      const pagesGeneration = pagesGenerationRef.current
      const holdPageForRetry = () =>
        setIncompletePage({ generation: pagesGeneration, page: targetPage, repos: requestRepos })
      setError('')
      setGithubPaginationLoading(true)
      // Shown rows carry edits made since their page loaded, so they win over the read ones.
      const append = (items: TaskItem[]) =>
        setItems((current) => {
          const seen = new Set(current.map((item) => item.key))
          return [
            ...current,
            ...items.filter((item) => {
              if (seen.has(item.key)) {
                return false
              }
              seen.add(item.key)
              return true
            })
          ]
        })
      try {
        const readPage = async (page: number) => {
          const read = await fetchGitHubItemsPage(client, requestRepos, page, isCurrent, {
            wakeWslDistro: retry
          })
          const failed = read.failedRepoIds.length > 0 && (await failedWithConnection(client))
          return failed || !isCurrent() ? null : read
        }
        // A row that moved up onto the last loaded page is on no later one.
        if (githubPagesShifted && targetPage > 0) {
          const lastLoaded = await readPage(targetPage - 1)
          if (!lastLoaded) {
            return
          }
          append(lastLoaded.items)
          const missed = lastLoaded.incompleteRepoIds.filter(
            (repoId) => !firstPageIncompleteRepoIds.includes(repoId)
          )
          if (missed.length > 0) {
            holdPageForRetry()
            setError(buildPartialRepositoryNotice(missed.length, requestRepos.length))
            return
          }
          setGithubPagesShifted(false)
        }
        const page = await readPage(targetPage)
        if (!page) {
          return
        }
        // A repo already missing rows on page one must not stall the rest.
        const newlyIncompleteRepoIds = page.incompleteRepoIds.filter(
          (repoId) => !firstPageIncompleteRepoIds.includes(repoId)
        )
        const incomplete = newlyIncompleteRepoIds.length > 0
        if (incomplete) {
          holdPageForRetry()
        }
        if (page.items.length === 0) {
          const emptyPage = {
            target: targetPage,
            failedCount: page.failedRepoIds.length,
            errorTypes: page.errorTypes
          }
          const { reason } = resolveEmptyPageOutcome({ ...emptyPage, countedTotalPages: null })
          if (!incomplete) {
            setStoppedAt({ generation: pagesGeneration, page: targetPage })
          }
          if (reason === 'window-unreachable') {
            setError(
              translate(
                'tasks.pagination.pageUnreachable',
                'Page {{page}} is beyond what GitHub search can return.',
                { page: targetPage + 1 }
              )
            )
            setWindowLimit((previous) => ({
              generation: pagesGeneration,
              pages: applyWindowPageLimit(
                previous?.generation === pagesGeneration ? previous.pages : null,
                targetPage
              )
            }))
          } else if (reason === 'load-failed') {
            setError(
              translate(
                'tasks.pagination.loadPageFailed',
                'Page {{page}} could not be loaded from GitHub.',
                { page: targetPage + 1 }
              )
            )
          } else {
            // Scrolling past the last page is the end of the list, not a failure.
            setGithubCountedTotalPages((previous) => applyEmptyPageClamp(previous, emptyPage))
          }
          return
        }
        const failedCount = new Set([...page.failedRepoIds, ...newlyIncompleteRepoIds]).size
        if (failedCount > 0) {
          setError(buildPartialRepositoryNotice(failedCount, requestRepos.length))
        }
        if (!incomplete) {
          // Pages stay as read so a full page still asks for the next; only the rows drop repeats.
          setGithubPages([...githubPages, page.items])
        }
        append(page.items)
      } catch (err) {
        if (isCurrent()) {
          holdPageForRetry()
          setError(
            err instanceof Error
              ? streamFailure('github', err)
              : translate(
                  'tasks.listErrors.loadMoreGitHubTasksFailed',
                  'Failed to load more GitHub tasks'
                )
          )
        }
      } finally {
        setGithubPaginationLoading(false)
      }
    },
    [
      client,
      clientRef,
      fetchGitHubItemsPage,
      firstPageIncompleteRepoIds,
      githubPages,
      githubPagesShifted,
      githubPaginationLoading,
      loadGenerationRef,
      pagesGenerationRef,
      loading,
      retryRepos,
      revalidating,
      selectedHostedRepos,
      setGithubCountedTotalPages,
      tasksSupported
    ]
  )
  // Refresh and Retry are user acts: bypass cached repos and lists, and allow starting a stopped WSL distro.
  const refreshTasks = useCallback(() => {
    if (client) {
      readGitHubListsFresh(client)
    }
    void repoListReload().catch(() => {})
    return loadTasks({ silent: true, wakeWslDistro: true })
  }, [client, loadTasks, repoListReload])
  const [pullingTasks, pullTasks] = useAskedRefresh(refreshTasks)
  return {
    ...model,
    connectLinearAccount,
    retryGitHubIssueSourceFetch,
    githubTotalPages,
    githubCanLoadUncountedNextPage,
    githubPerRepoLimit,
    // Reading a page keeps this, so rows held for it don't show and then move.
    githubHasMorePages:
      !nextPageStopped && (githubPages.length < githubTotalPages || githubCanLoadUncountedNextPage),
    githubCanShowPagination,
    githubCanRetryPage,
    handleGitHubPageChange,
    refreshTasks,
    pullingTasks,
    pullTasks,
    retryGitHubPage: () => handleGitHubPageChange(githubPages.length, true)
  }
}

export type TaskPaginationActionsModel = ReturnType<typeof useMobileTasksTaskPaginationActions>
