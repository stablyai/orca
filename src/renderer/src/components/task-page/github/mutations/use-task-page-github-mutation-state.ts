import type { TaskPageLinearCreationStateModel } from '../../linear/creation/use-task-page-linear-creation-state'
import { getGitHubTaskKind } from '../../../../../../shared/work-items/task-github-search'
import { useMemo, useLayoutEffect, useEffect, useCallback, useRef, useState } from 'react'
import { parseTaskQuery } from '../../../../../../shared/work-items/task-query'
import {
  setTaskPageGitHubMutationQueryKey,
  getTaskPageGitHubConfirmedAuthorityItemKeys
} from '@/components/task-page/github/mutations/task-page-github-work-item-mutation-registry'
import { getOrCreateQuietRevalidateState } from '@/components/task-page/github/refresh/task-page-github-work-item-quiet-state'
import type { TaskPageGitHubPatchWorkItem } from '@/components/task-page/github/mutations/task-page-github-work-item-mutation-types'
import { useAppStore } from '@/store/index'
import { useTaskPageGitHubWorkItemMutation } from '@/components/task-page/github/mutations/useTaskPageGitHubWorkItemMutation'
import { rebuildSoftHiddenKeysFromPendingAndSticky } from '@/components/task-page/github/mutations/task-page-github-work-item-mutation-composition'
import { getTaskPageRepoSourceContext } from '../../../../lib/work-items/task-repo-source-context'
import { useTaskPageSourceDisplay } from '../../use-task-page-source-display'
export function useTaskPageGitHubMutationState(model: TaskPageLinearCreationStateModel) {
  const {
    selectedRepos,
    taskSource,
    githubMode,
    appliedTaskSearch,
    activeTaskPreset,
    setQuietRefreshNonce,
    githubViewerLogin,
    setGitHubViewerLogin,
    pages,
    patchTaskPageWorkItemRows
  } = model
  const activeGithubTaskKind = getGitHubTaskKind(activeTaskPreset, appliedTaskSearch)
  const appliedTaskQuery = useMemo(() => parseTaskQuery(appliedTaskSearch), [appliedTaskSearch])

  // Why: multi-repo queryKey omits a singular sourceScope (scopes include repoId).
  const githubWorkItemMutationQueryKey = useMemo(() => {
    const hostOrSetupIds = [
      ...new Set(
        selectedRepos.map((repo) => {
          const ctx = getTaskPageRepoSourceContext(repo, 'github')
          return ctx?.projectHostSetupId || ctx?.hostId || 'local'
        })
      )
    ].sort()
    const repoIds = selectedRepos.map((repo) => repo.id).sort()
    return `${githubMode}::${hostOrSetupIds.join(',')}::${repoIds.join(',')}::${appliedTaskSearch}`
  }, [appliedTaskSearch, githubMode, selectedRepos])
  useLayoutEffect(() => {
    setTaskPageGitHubMutationQueryKey(githubWorkItemMutationQueryKey)
  }, [githubWorkItemMutationQueryKey])
  // A cold start's first probe can come back empty; PR lanes and @me soft-hides need the login.
  const [viewerReadAttempt, setViewerReadAttempt] = useState(0)
  useEffect(() => {
    let cancelled = false
    const timer = setTimeout(() => {
      void window.api.gh
        .viewer()
        .then((viewer) => viewer?.login ?? null)
        .catch(() => null)
        .then((login) => {
          if (cancelled) {
            return
          }
          setGitHubViewerLogin(login)
          if (!login && viewerReadAttempt < 2) {
            setViewerReadAttempt(viewerReadAttempt + 1)
          }
        })
    }, viewerReadAttempt * 5_000)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [setGitHubViewerLogin, viewerReadAttempt])
  const scheduleQuietRevalidate = useCallback(() => {
    setQuietRefreshNonce((current) => current + 1)
  }, [setQuietRefreshNonce])
  const patchCoordinatedGitHubWorkItem = useCallback(
    (...args: Parameters<TaskPageGitHubPatchWorkItem>): void => {
      const [id, patch, repoId, options] = args
      useAppStore.getState().patchWorkItem(id, patch, repoId, options)
      if (repoId) {
        patchTaskPageWorkItemRows(
          {
            id,
            repoId
          },
          patch
        )
      }
    },
    [patchTaskPageWorkItemRows]
  )
  const githubWorkItemMutation = useTaskPageGitHubWorkItemMutation({
    queryKey: githubWorkItemMutationQueryKey,
    query: appliedTaskQuery,
    viewerLogin: githubViewerLogin,
    patchWorkItem: patchCoordinatedGitHubWorkItem
  })
  useLayoutEffect(() => {
    rebuildSoftHiddenKeysFromPendingAndSticky({
      query: appliedTaskQuery,
      queryKey: githubWorkItemMutationQueryKey,
      viewerLogin: githubViewerLogin,
      items: pages.flatMap((page) => page ?? [])
    })
  }, [appliedTaskQuery, githubViewerLogin, githubWorkItemMutationQueryKey, pages])
  const observedQuietScopeRef = useRef({
    queryKey: '',
    dirtyGeneration: -1
  })
  useEffect(() => {
    if (taskSource !== 'github' || githubMode !== 'items') {
      observedQuietScopeRef.current = {
        queryKey: '',
        dirtyGeneration: -1
      }
      return
    }
    const quietState = getOrCreateQuietRevalidateState(githubWorkItemMutationQueryKey)
    const enteringScope = observedQuietScopeRef.current.queryKey !== githubWorkItemMutationQueryKey
    const dirtyAdvanced = quietState.dirtyGeneration > observedQuietScopeRef.current.dirtyGeneration
    observedQuietScopeRef.current = {
      queryKey: githubWorkItemMutationQueryKey,
      dirtyGeneration: quietState.dirtyGeneration
    }
    if (
      getTaskPageGitHubConfirmedAuthorityItemKeys().size > 0 &&
      (enteringScope || dirtyAdvanced)
    ) {
      scheduleQuietRevalidate()
    }
  }, [
    githubMode,
    githubWorkItemMutation.softHiddenItemKeys,
    githubWorkItemMutationQueryKey,
    scheduleQuietRevalidate,
    taskSource
  ])
  const nextModel = model as typeof model & {
    activeGithubTaskKind: typeof activeGithubTaskKind
    appliedTaskQuery: typeof appliedTaskQuery
    githubWorkItemMutationQueryKey: typeof githubWorkItemMutationQueryKey
    scheduleQuietRevalidate: typeof scheduleQuietRevalidate
    patchCoordinatedGitHubWorkItem: typeof patchCoordinatedGitHubWorkItem
    githubWorkItemMutation: typeof githubWorkItemMutation
    observedQuietScopeRef: typeof observedQuietScopeRef
  }
  nextModel.activeGithubTaskKind = activeGithubTaskKind
  nextModel.appliedTaskQuery = appliedTaskQuery
  nextModel.githubWorkItemMutationQueryKey = githubWorkItemMutationQueryKey
  nextModel.scheduleQuietRevalidate = scheduleQuietRevalidate
  nextModel.patchCoordinatedGitHubWorkItem = patchCoordinatedGitHubWorkItem
  nextModel.githubWorkItemMutation = githubWorkItemMutation
  nextModel.observedQuietScopeRef = observedQuietScopeRef
  return useTaskPageSourceDisplay(nextModel)
}
export type TaskPageGitHubMutationStateModel = ReturnType<typeof useTaskPageGitHubMutationState>
