import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { TaskPageGroups } from '../../task-page-groups'
import { useCallback, useMemo, useEffect, useRef, useState } from 'react'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import type { GitHubAssignableUser } from '../../../../../../shared/github/pull-requests/pull-request-types'
import {
  patchTaskPageGitHubWorkItemPages,
  overlayPendingOnTaskPagePages
} from '@/components/task-page/github/mutations/task-page-github-work-item-mutation-pages'
import {
  type TaskPageRepoSourceState,
  buildTaskPageRepoSourceState,
  selectTaskPageUnresolvedSourceRepos,
  reconcileTaskPagePagesWithWorkItemsCache
} from '@/components/task-page/task-page-cache-selectors'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
export function useTaskPageGitHubCacheReconciliation(
  groups: Pick<
    TaskPageGroups,
    'repoScope' | 'sourceState' | 'githubModeState' | 'githubPages' | 'githubLoad' | 'githubCache'
  >
) {
  const { selectedRepos } = groups.repoScope
  const { taskSource } = groups.sourceState
  const { githubMode } = groups.githubModeState
  const { setPages } = groups.githubPages
  const { setTasksRefreshing, setTaskRefreshNonce } = groups.githubLoad
  const { selectedWorkItemsCacheEntries, sourceDisplayWorkItemsCacheEntries } = groups.githubCache
  const patchTaskPageWorkItemRows = useCallback(
    (
      itemKey: {
        id: string
        repoId: string
        repoHostId: ExecutionHostId | undefined
      },
      patch: Partial<GitHubWorkItem>,
      shouldPatch?: (item: GitHubWorkItem) => boolean
    ): void => {
      setPages((current) => {
        return patchTaskPageGitHubWorkItemPages(current, itemKey, patch, shouldPatch)
      })
    },
    [setPages]
  )
  const handleDialogReviewRequestsChange = useCallback(
    (
      itemKey: {
        id: string
        repoId: string
        repoHostId: ExecutionHostId | undefined
      },
      reviewRequests: GitHubAssignableUser[]
    ): void => {
      patchTaskPageWorkItemRows(itemKey, {
        reviewRequests
      })
    },
    [patchTaskPageWorkItemRows]
  )

  // Read source/retry state from rendered cache entry refs so shallow equality excludes unrelated writes without extra IPC.
  const perRepoSourceState = useMemo<TaskPageRepoSourceState[]>(
    () => buildTaskPageRepoSourceState(selectedRepos, selectedWorkItemsCacheEntries),
    [selectedRepos, selectedWorkItemsCacheEntries]
  )
  // Source displays (summary, repo link, Filters source row) only; notices, Retry and filters stay on current state.
  const githubSourceDisplayState = useMemo<TaskPageRepoSourceState[]>(
    () => buildTaskPageRepoSourceState(selectedRepos, sourceDisplayWorkItemsCacheEntries),
    [selectedRepos, sourceDisplayWorkItemsCacheEntries]
  )

  // Unresolved sources otherwise look like genuine zero results; name them and offer Retry.
  const unresolvedSourceRepos = useMemo(
    () => selectTaskPageUnresolvedSourceRepos(selectedRepos, perRepoSourceState),
    [selectedRepos, perRepoSourceState]
  )
  useEffect(() => {
    if (taskSource !== 'github' || githubMode !== 'items') {
      return
    }
    // Copy patched cache rows into local pages and overlay pending mutations so refetches cannot clobber coordinator fields.
    setPages((current) =>
      reconcileTaskPagePagesWithWorkItemsCache(current, selectedWorkItemsCacheEntries).map((page) =>
        page ? (overlayPendingOnTaskPagePages([page])[0] ?? []) : null
      )
    )
  }, [githubMode, selectedWorkItemsCacheEntries, taskSource, setPages])

  // Toast upstream fallback once per repo; keep the preference so re-adding upstream restores it.
  const fellBackToastedRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (taskSource !== 'github') {
      return
    }
    for (const [index, r] of selectedRepos.entries()) {
      const entry = selectedWorkItemsCacheEntries[index]
      if (!entry?.issueSourceFellBack) {
        continue
      }
      if (fellBackToastedRef.current.has(r.id)) {
        continue
      }
      const prSlug = entry.sources?.prs
        ? `${entry.sources.prs.owner}/${entry.sources.prs.repo}`
        : r.displayName
      toast.message(
        translate(
          'auto.components.TaskPage.f4374519ae',
          'Your preferred issue source (upstream) is no longer configured for {{value0}}. Using origin.',
          {
            value0: prSlug
          }
        )
      )
      fellBackToastedRef.current.add(r.id)
    }
  }, [selectedRepos, selectedWorkItemsCacheEntries, taskSource])

  // Cached retries never set tasksLoading; track source keys so only the clicked banner shows progress.
  const [retryingSourceKeys, setRetryingSourceKeys] = useState<ReadonlySet<string>>(() => new Set())
  const handleRetryIssuesFetch = useCallback(
    (sourceKey: string) => {
      const source = perRepoSourceState.find((s) => s.sourceKey === sourceKey)
      if (!source) {
        return
      }
      // Force-refresh all repos to bypass failing in-flight deduplication, while keeping retry feedback source-scoped.
      setRetryingSourceKeys((prev) => {
        const next = new Set(prev)
        next.add(source.sourceKey)
        return next
      })
      setTaskRefreshNonce((n) => n + 1)
    },
    [perRepoSourceState, setTaskRefreshNonce]
  )
  const handleRefreshGithubTasks = useCallback((): void => {
    setTasksRefreshing(true)
    setTaskRefreshNonce((current) => current + 1)
  }, [setTasksRefreshing, setTaskRefreshNonce])
  return {
    patchTaskPageWorkItemRows,
    handleDialogReviewRequestsChange,
    perRepoSourceState,
    githubSourceDisplayState,
    unresolvedSourceRepos,
    retryingSourceKeys,
    setRetryingSourceKeys,
    handleRetryIssuesFetch,
    handleRefreshGithubTasks
  }
}
