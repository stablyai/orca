import { useCallback, useEffect, useMemo } from 'react'
import { githubProjectHost } from '../../../../src/shared/github/projects/project-identity'
import { mapWithConcurrency } from '../item-detail/mobile-tasks-item-mapping'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import type { GitHubProjectRow } from '../mobile-tasks-view-state-types'
import { hasSettledHostRepoList } from '../repositories/host-repo-list'
import { GITHUB_REPO_CONCURRENCY } from '../task-list/mobile-tasks-options'
import { findRepoForGitHubProjectRepository } from './github-project-repo-match'
import { githubProjectRepoSlugRead } from './mobile-task-project-board-operations'
import type { ProjectProjectionModel } from './use-mobile-tasks-project-projection'
import type { ProjectBoardState } from './use-project-board-state'

/** Finds which Orca project a board row's repository is, asking the host for each project's GitHub address. */
export function useProjectBoardRepositories(
  screen: Pick<
    ProjectProjectionModel,
    | 'client'
    | 'connState'
    | 'effectiveRepoIds'
    | 'githubMode'
    | 'githubRepoSlugCache'
    | 'hostedRepos'
    | 'provider'
    | 'repoList'
    | 'serverRepoList'
    | 'setGithubRepoSlugCache'
    | 'taskStateHydrated'
    | 'tasksSupported'
  >,
  state: Pick<ProjectBoardState, 'githubProjectSettings' | 'githubProjectTable'>
) {
  const {
    client,
    connState,
    effectiveRepoIds,
    githubMode,
    githubRepoSlugCache,
    hostedRepos,
    provider,
    repoList,
    serverRepoList,
    setGithubRepoSlugCache,
    taskStateHydrated,
    tasksSupported
  } = screen
  const { githubProjectSettings, githubProjectTable } = state
  const activeGitHubProject = githubProjectSettings.activeProject
  const activeGitHubProjectHost = githubProjectHost(
    githubProjectTable?.project.host ?? activeGitHubProject?.host
  )
  const findProjectRowRepo = useCallback(
    // `githubHost` is the Project host an earlier lookup used, for a row that outlives a Project switch.
    (row: GitHubProjectRow, githubHost?: string): RepoSummary | null =>
      findRepoForGitHubProjectRepository(
        row.content.repository,
        hostedRepos,
        githubRepoSlugCache,
        githubHost ?? activeGitHubProjectHost,
        effectiveRepoIds
      ),
    [activeGitHubProjectHost, effectiveRepoIds, githubRepoSlugCache, hostedRepos]
  )
  const liveTaskRepos = useMemo(() => new Set(serverRepoList), [serverRepoList])
  const needsProjectSlug = useCallback(
    (repo: RepoSummary) => {
      const cached = githubRepoSlugCache[repo.id]
      // A mirror can fail before its server answers. Retry once when the live registration arrives.
      return (
        !cached || cached.path !== repo.path || (cached.retryWhenLive && liveTaskRepos.has(repo))
      )
    },
    [githubRepoSlugCache, liveTaskRepos]
  )
  const githubProjectRepoSlugReady = useMemo(
    () => hasSettledHostRepoList(repoList.state) && !hostedRepos.some(needsProjectSlug),
    [hostedRepos, needsProjectSlug, repoList.state]
  )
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
  return {
    activeGitHubProject,
    activeGitHubProjectHost,
    findProjectRowRepo,
    githubProjectRepoSlugReady
  }
}

export type ProjectBoardRepositories = ReturnType<typeof useProjectBoardRepositories>
