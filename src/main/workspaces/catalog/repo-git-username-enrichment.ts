import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { Repo } from '../../../shared/repository/repo-types'
import { resolveLocalGitUsernameDetailed } from '../../git/repositories/git-username'
import { blockedWslDistroForPath, wslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import { outsideWslUserAct } from '../../wsl/discovery/wsl-user-act-scope'
import { isWslMoveRepoBlocked } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'
import { indexProjectRuntimeReadGitOptions } from '../execution-host/project-runtime-git-options'
import type { ProjectRuntimeResolutionStore } from '../execution-host/local-project-runtime-resolution'
import { isLocalGitRuntimeRouterInstalled } from '../../git/command-runner/host-routing/local-git-runtime-route'

type RepoUsernameStore = ProjectRuntimeResolutionStore & {
  getRepos(): Repo[]
  parts: {
    projects: {
      // Repo ids can repeat across hosts.
      setResolvedRepoGitUsername(
        target: Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>,
        username: string
      ): boolean
    }
  }
}

type EnrichmentOptions = {
  onChanged?: () => void
}

// Probe once per location per session; serve the persisted value between launches.
const attemptedLocations = new Set<string>()
let enrichmentInFlight: Promise<void> | null = null
let rerunRequested = false

function getRepoLocationKey(repo: Pick<Repo, 'path' | 'connectionId' | 'executionHostId'>): string {
  return `${getRepoExecutionHostId(repo)}\0${repo.path}`
}

async function enrichRepoGitUsernamesInBackground(
  store: RepoUsernameStore,
  options: EnrichmentOptions
): Promise<void> {
  const repos = store.getRepos()
  const liveLocations = new Set(
    repos.filter((repo) => repo.kind !== 'folder' && !repo.connectionId).map(getRepoLocationKey)
  )
  for (const location of attemptedLocations) {
    if (!liveLocations.has(location)) {
      attemptedLocations.delete(location)
    }
  }
  const candidates = repos.filter(
    (repo) =>
      repo.kind !== 'folder' &&
      !repo.connectionId &&
      !attemptedLocations.has(getRepoLocationKey(repo))
  )
  // One index per sweep, built only on Windows with a WSL runtime (#74913: no per-repo project scan).
  const runtimeGit = indexProjectRuntimeReadGitOptions(store, candidates)
  let changed = false
  for (const repo of candidates) {
    // A moving project, or one a committed move gave to its WSL host, keeps its Git off wsl.exe.
    // It stays unattempted, so a move that resets is probed on a later pass.
    if (isWslMoveRepoBlocked(repo)) {
      continue
    }
    // A local project's runtime may run its Git in a distro, whatever its path.
    const git = runtimeGit?.get(repo) ?? {}
    // Git on a stopped distro's repo boots it; leave it unattempted so a later pass retries.
    if (
      wslDistroForPath(repo.path, git.wslDistro) &&
      (await blockedWslDistroForPath(repo.path, git.wslDistro))
    ) {
      continue
    }
    const location = getRepoLocationKey(repo)
    attemptedLocations.add(location)
    const { username, authoritative, wslSkipped } = await resolveLocalGitUsernameDetailed(
      repo.path,
      {
        ...git,
        ...(isLocalGitRuntimeRouterInstalled() ? { admissionTier: 'background' as const } : {})
      }
    )
    // The distro stopped after the check: keep the saved username and retry on a later pass.
    if (wslSkipped) {
      attemptedLocations.delete(location)
      continue
    }
    // Preserve cached usernames on failure; authoritative empty results clear stale accounts.
    if (!authoritative && !username) {
      continue
    }
    if (store.parts.projects.setResolvedRepoGitUsername(repo, username)) {
      changed = true
    }
  }
  if (changed) {
    options.onChanged?.()
  }
}

// Keep repo-list calls subprocess-free to avoid blocking startup.
export function enrichRepoGitUsernames(
  store: RepoUsernameStore,
  options: EnrichmentOptions = {}
): void {
  if (enrichmentInFlight) {
    // Pick up repos added while the current pass was probing.
    rerunRequested = true
    return
  }
  // One shared pass for every repo: a request inside a WSL user act must not lend it that act.
  enrichmentInFlight = outsideWslUserAct(() => enrichRepoGitUsernamesInBackground(store, options))
    .catch((error: unknown) => {
      console.error('[repo-username] Failed to enrich git usernames:', error)
    })
    .finally(() => {
      enrichmentInFlight = null
      if (rerunRequested) {
        rerunRequested = false
        enrichRepoGitUsernames(store, options)
      }
    })
}
