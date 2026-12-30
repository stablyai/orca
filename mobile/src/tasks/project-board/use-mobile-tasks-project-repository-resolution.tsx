import type { ProjectProjectionModel } from './use-mobile-tasks-project-projection'
import { githubProjectIdentityKey as githubProjectKey } from '../../../../src/shared/github/projects/project-identity'
import { useEffect, useMemo } from 'react'
import { GITHUB_REPO_CONCURRENCY } from '../task-list/mobile-tasks-options'
import {
  getGitHubReviewerSeedUsers,
  mergeGitHubAssignableUsers
} from '../item-detail/mobile-tasks-reviewer-linear'
import { mapWithConcurrency } from '../item-detail/mobile-tasks-item-mapping'
import { githubProjectRepoSlugRead } from './mobile-task-project-board-operations'

export function useMobileTasksProjectRepositoryResolution(model: ProjectProjectionModel) {
  const {
    actionItem,
    activeGitHubProject,
    client,
    connState,
    detailPayload,
    githubMode,
    githubProjectSettings,
    githubProjectTable,
    githubProjectViews,
    liveTaskRepos,
    needsProjectSlug,
    hostedRepos,
    itemAssignableUsers,
    provider,
    setGithubRepoSlugCache,
    taskStateHydrated,
    tasksSupported
  } = model
  useEffect(() => {
    if (
      !client ||
      connState !== 'connected' ||
      !tasksSupported ||
      !taskStateHydrated ||
      provider !== 'github' ||
      githubMode !== 'project'
    ) {
      return
    }
    const missing = hostedRepos.filter(needsProjectSlug)
    if (missing.length === 0) {
      return
    }

    let cancelled = false
    void mapWithConcurrency(missing, GITHUB_REPO_CONCURRENCY, async (repo) => {
      try {
        const reply = await githubProjectRepoSlugRead.request(
          client,
          { repo: `id:${repo.id}` },
          { timeoutMs: 30_000 }
        )
        const result = githubProjectRepoSlugRead.interpret(reply)
        return { repoId: repo.id, entry: { path: repo.path, repository: result } }
      } catch {
        return {
          repoId: repo.id,
          entry: {
            path: repo.path,
            repository: null,
            failed: true,
            retryWhenLive: !liveTaskRepos.has(repo)
          }
        }
      }
    }).then((entries) => {
      if (cancelled) {
        return
      }
      setGithubRepoSlugCache((current) => {
        const next = { ...current }
        for (const entry of entries) {
          next[entry.repoId] = entry.entry
        }
        return next
      })
    })

    return () => {
      cancelled = true
    }
  }, [
    client,
    connState,
    githubMode,
    liveTaskRepos,
    needsProjectSlug,
    hostedRepos,
    provider,
    taskStateHydrated,
    tasksSupported
  ])
  const activeGitHubProjectKey = activeGitHubProject ? githubProjectKey(activeGitHubProject) : null
  const activeGitHubProjectViewId = activeGitHubProjectKey
    ? githubProjectSettings.lastViewByProject[activeGitHubProjectKey]?.viewId
    : undefined
  const activeGitHubProjectView =
    githubProjectViews.find((view) => view.id === activeGitHubProjectViewId) ??
    (githubProjectTable
      ? {
          id: githubProjectTable.selectedView.id,
          number: githubProjectTable.selectedView.number,
          name: githubProjectTable.selectedView.name,
          layout: githubProjectTable.selectedView.layout
        }
      : null)
  const itemReviewerCandidates = useMemo(() => {
    if (!actionItem || actionItem.provider !== 'github' || actionItem.source.type !== 'pr') {
      return []
    }
    const reviewerSeedUsers = getGitHubReviewerSeedUsers({
      reviewRequests:
        detailPayload?.provider === 'github'
          ? detailPayload.reviewRequests
          : actionItem.source.reviewRequests,
      latestReviews:
        detailPayload?.provider === 'github'
          ? detailPayload.latestReviews
          : actionItem.source.latestReviews,
      author: actionItem.source.author
    })
    const authorLogin = actionItem.source.author?.trim().toLowerCase() ?? null
    return mergeGitHubAssignableUsers(itemAssignableUsers, reviewerSeedUsers).filter(
      (user) => user.login.trim().toLowerCase() !== authorLogin
    )
  }, [actionItem, detailPayload, itemAssignableUsers])
  const itemSelectedReviewerLogins = useMemo(() => {
    if (!actionItem || actionItem.provider !== 'github' || actionItem.source.type !== 'pr') {
      return new Set<string>()
    }
    const reviewRequests =
      detailPayload?.provider === 'github'
        ? detailPayload.reviewRequests
        : (actionItem.source.reviewRequests ?? [])
    return new Set(
      reviewRequests.map((reviewer) => reviewer.login.trim().toLowerCase()).filter(Boolean)
    )
  }, [actionItem, detailPayload])
  return {
    ...model,
    activeGitHubProjectKey,
    activeGitHubProjectViewId,
    activeGitHubProjectView,
    itemReviewerCandidates,
    itemSelectedReviewerLogins
  }
}

export type ProjectRepositoryResolutionModel = ReturnType<
  typeof useMobileTasksProjectRepositoryResolution
>
