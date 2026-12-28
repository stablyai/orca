import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { getRepoKind } from '../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import {
  getRepoExecutionHostId,
  getRepoSshConnectionId,
  getSshTargetIdForExecutionHost,
  toRuntimeExecutionHostId,
  getSettingsFocusedExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeHostPart,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getRepoHostIdentity } from '../../../../shared/repository/repo-host-identity'
import { getIndexedReposById } from './repository-catalog-index'

type RepoIdentityParts = Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>

export function worktreeBelongsToHost(worktree: { hostId?: string }, hostId: string): boolean {
  return (worktree.hostId ?? LOCAL_EXECUTION_HOST_ID) === hostId
}

export function getRepoRowIdentity(repo: RepoIdentityParts): string {
  return JSON.stringify([getRepoHostIdentity(repo), normalizeHostPart(repo.connectionId)])
}

/** One exact row: a paired server's twins share its `runtime:` host and differ by nested SSH target. */
export function isSameRepoRow(left: RepoIdentityParts, right: RepoIdentityParts): boolean {
  return (
    getRepoHostIdentity(left) === getRepoHostIdentity(right) &&
    normalizeHostPart(left.connectionId) === normalizeHostPart(right.connectionId)
  )
}

export function isSameRepoTarget(left: Repo, right: Repo): boolean {
  return (
    isSameRepoRow(left, right) &&
    left.path === right.path &&
    left.addedAt === right.addedAt &&
    getRepoKind(left) === getRepoKind(right)
  )
}

export function repoMatchesHostIdentity(
  repo: RepoIdentityParts,
  repoId: string,
  hostId: string
): boolean {
  return repo.id === repoId && getRepoExecutionHostId(repo) === hostId
}

export function repoOwnsWorktreeHost(
  repo: RepoIdentityParts,
  worktree: { hostId?: ExecutionHostId; runtimeOwnerEnvironmentId?: string }
): boolean {
  const owner = worktree.runtimeOwnerEnvironmentId?.trim()
  const hostId = owner
    ? toRuntimeExecutionHostId(owner)
    : (worktree.hostId ?? LOCAL_EXECUTION_HOST_ID)
  return (
    getRepoExecutionHostId(repo) === hostId &&
    (!hostId.startsWith('runtime:') ||
      getRepoSshConnectionId(repo) === getSshTargetIdForExecutionHost(worktree.hostId))
  )
}

/** The worktree's project on its own computer; another computer may register the same id. */
export function findRepoOfWorktree(
  repos: readonly Repo[],
  worktree: Pick<Worktree, 'repoId' | 'hostId' | 'runtimeOwnerEnvironmentId'>
): Repo | undefined {
  return repos.find((repo) => repo.id === worktree.repoId && repoOwnsWorktreeHost(repo, worktree))
}

/** A lone row needs no host stamp; same-id rows must match the worktree's host, never a guess. */
export function findRepoOfTwinSafeWorktree(
  repos: readonly Repo[],
  worktree: Pick<Worktree, 'repoId' | 'hostId' | 'runtimeOwnerEnvironmentId'>
): Repo | undefined {
  const rows = getIndexedReposById(repos, worktree.repoId)
  return rows.length > 1 ? findRepoOfWorktree(rows, worktree) : rows[0]
}

export function findRepoForHost<T extends RepoIdentityParts>(
  repos: readonly T[],
  repoId: string,
  options: {
    hostId?: ExecutionHostId | (string & {}) | null
    settings?: Pick<GlobalSettings, 'activeRuntimeEnvironmentId'> | null
  } = {}
): T | null {
  const matchingRepos = repos.filter((repo) => repo.id === repoId)
  if (matchingRepos.length === 0) {
    return null
  }

  if (options.hostId) {
    return matchingRepos.find((repo) => getRepoExecutionHostId(repo) === options.hostId) ?? null
  }

  if (matchingRepos.length === 1) {
    return matchingRepos[0]
  }

  const focusedHostId = getSettingsFocusedExecutionHostId(options.settings)
  const focusedMatches = matchingRepos.filter(
    (repo) => getRepoExecutionHostId(repo) === focusedHostId
  )
  // Even focused hosts can contain duplicate IDs; refuse bare-ID ambiguity instead of guessing an owner.
  return focusedMatches.length === 1 ? focusedMatches[0] : null
}

// Paired servers accept a bare ID. Check uniqueness before dispatch and again on reply.
export function matchesRegistration(
  repos: readonly Repo[],
  id: string,
  hostId: string,
  expected?: Repo
): boolean {
  if (!expected) {
    return true
  }
  const matches = repos.filter((row) => repoMatchesHostIdentity(row, id, hostId))
  return matches.length === 1 && isSameRepoTarget(matches[0], expected)
}
