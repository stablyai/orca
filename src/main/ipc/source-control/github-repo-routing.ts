import { resolve } from 'node:path'
import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import type {
  GitHubPRRefreshCandidate,
  GitHubPRRefreshEnqueueResult
} from '../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { TaskSourceContext } from '../../../shared/work-items/task-source-context'
import {
  notePRRefreshValidationDenial,
  type PRRefreshValidationDenialReason
} from '../../github/pull-requests/refresh/pr-refresh-validation-backoff'
import type { Store } from '../../persistence/loading-store/store'
import {
  getLocalProjectGhExecOptions,
  type LocalProjectGhExecOptions
} from '../../workspaces/execution-host/project-runtime-git-options'
import {
  guardWslUncPathAccess,
  WslDistroStoppedError
} from '../../wsl/filesystem/wsl-unc-access-gate'

export type GitHubRepoScopedArgs = {
  repoPath: string
  repoId?: string | null
  repoOwnerExecutionHostId?: string
  sourceContext?: TaskSourceContext | null
}

type RegisteredRepoValidationResult =
  | { kind: 'ok'; repo: Repo }
  | { kind: 'denied'; reason: PRRefreshValidationDenialReason; message: string }

type RegisteredRepoQuery = {
  repoPath: string
  repoId?: string | null
  repoOwnerExecutionHostId?: string
  /** Picks between twins (one id on two hosts); a lone row's own fields still win (they may be stale). */
  hostHint?: Parameters<typeof getRepoExecutionHostId>[0] | null
  sourceContext?: TaskSourceContext | null
}

function validateRegisteredRepo(
  query: RegisteredRepoQuery,
  repos: readonly Repo[]
): RegisteredRepoValidationResult {
  const { repoId, sourceContext } = query
  const resolvedRepoPath = resolve(query.repoPath)
  const idRows = repoId ? repos.filter((candidate) => candidate.id === repoId) : []
  if (repoId && idRows.length === 0) {
    return {
      kind: 'denied',
      reason: 'unknown-repo',
      message: 'Access denied: unknown repository path'
    }
  }
  // Same-ID twins can live on different hosts; match path as well as ID.
  const pathRows = (repoId ? idRows : repos).filter(
    (candidate) => resolve(candidate.path) === resolvedRepoPath
  )
  if (pathRows.length === 0) {
    return repoId
      ? {
          kind: 'denied',
          reason: 'repo-path-mismatch',
          message: 'Access denied: repository path does not match repo id'
        }
      : {
          kind: 'denied',
          reason: 'unknown-repo',
          message: 'Access denied: unknown repository path'
        }
  }
  const ownerHostId =
    query.repoOwnerExecutionHostId ??
    (sourceContext?.provider === 'github' ? sourceContext.hostId : null)
  if (ownerHostId) {
    const repo = pathRows.find(
      (candidate) =>
        getRepoExecutionHostId(candidate) === ownerHostId &&
        (sourceContext?.provider !== 'github' || sourceContext.hostId === ownerHostId)
    )
    return repo
      ? { kind: 'ok', repo }
      : {
          kind: 'denied',
          reason: 'host-mismatch',
          message: 'Access denied: GitHub source host does not match repository host'
        }
  }
  const hintHostId = query.hostHint ? getRepoExecutionHostId(query.hostHint) : null
  const repo =
    (hintHostId
      ? pathRows.find((candidate) => getRepoExecutionHostId(candidate) === hintHostId)
      : undefined) ?? pathRows[0]
  return { kind: 'ok', repo }
}

function registeredRepoQuery(args: string | GitHubRepoScopedArgs): RegisteredRepoQuery {
  return typeof args === 'string'
    ? { repoPath: args }
    : {
        repoPath: args.repoPath,
        repoId: args.repoId,
        repoOwnerExecutionHostId: args.repoOwnerExecutionHostId,
        sourceContext: args.sourceContext
      }
}

function prRefreshCandidateQuery(candidate: GitHubPRRefreshCandidate): RegisteredRepoQuery {
  return {
    repoPath: candidate.repoPath,
    repoId: candidate.repoId,
    hostHint: { connectionId: candidate.connectionId, executionHostId: candidate.executionHostId }
  }
}

function assertRegisteredRepo(query: RegisteredRepoQuery, store: Store): Repo {
  const result = validateRegisteredRepo(query, store.getRepos())
  if (result.kind === 'denied') {
    throw new Error(result.message)
  }
  return result.repo
}

export function assertRegisteredGitHubRepo(
  args: string | GitHubRepoScopedArgs,
  store: Store
): Repo {
  return assertRegisteredRepo(registeredRepoQuery(args), store)
}

export function assertRegisteredPRRefreshCandidateRepo(
  candidate: GitHubPRRefreshCandidate,
  store: Store
): Repo {
  return assertRegisteredRepo(prRefreshCandidateQuery(candidate), store)
}

/** Match the queue identity: registered path plus execution host. */
export function isPRRefreshCandidateRegistered(
  candidate: GitHubPRRefreshCandidate,
  repos: readonly Repo[]
): boolean {
  const repoPath = resolve(candidate.repoPath)
  const hostId = getRepoExecutionHostId(candidate)
  return repos.some(
    (repo) => resolve(repo.path) === repoPath && getRepoExecutionHostId(repo) === hostId
  )
}

export function getGitHubRepoConnectionId(repo: Repo): string | null {
  return repo.connectionId ?? null
}

export function getGitHubLocalGitOptionArgs(
  store: Store,
  repo: Repo
): [] | [LocalProjectGhExecOptions] {
  const localGitOptions = getLocalProjectGhExecOptions(store, repo)
  return Object.keys(localGitOptions).length > 0 ? [localGitOptions] : []
}

/**
 * gh (and its git remote probe) for a WSL repo runs in that distro, which boots it when stopped.
 * A poll refuses instead (E9); `wake` marks a user act, e.g. Refresh, that may start it.
 * `retryStartsIt: false` words the refusal for surfaces whose Retry is itself a background read.
 */
export async function readGitHubRepoUnlessWslStopped<T>(
  store: Store,
  repo: Repo,
  read: () => Promise<T>,
  options: GitHubRepoWslReadOptions = {}
): Promise<T> {
  return readGitHubRepoPathUnlessWslStopped(
    repo.path,
    getLocalProjectGhExecOptions(store, repo).wslDistro,
    read,
    options
  )
}

export type GitHubRepoWslReadOptions = { wake?: boolean; retryStartsIt?: boolean }

/** readGitHubRepoUnlessWslStopped for a caller already holding the repo's gh distro, e.g. the runtime. */
export async function readGitHubRepoPathUnlessWslStopped<T>(
  repoPath: string,
  wslDistro: string | undefined,
  read: () => Promise<T>,
  options: GitHubRepoWslReadOptions = {}
): Promise<T> {
  try {
    return await guardWslUncPathAccess(repoPath, read, { wake: options.wake, wslDistro })
  } catch (error) {
    if (options.retryStartsIt === false && error instanceof WslDistroStoppedError) {
      throw new WslDistroStoppedError(error.distro, { retryStartsIt: false })
    }
    throw error
  }
}

export function applyRegisteredRepoToPRRefreshCandidate(
  store: Store,
  repo: Repo,
  candidate: GitHubPRRefreshCandidate
): GitHubPRRefreshCandidate {
  const localGitOptions = getGitHubLocalGitOptionArgs(store, repo)[0]
  const appliedCandidate = { ...candidate }
  delete appliedCandidate.localGitOptions
  delete appliedCandidate.connectionId
  delete appliedCandidate.executionHostId
  delete appliedCandidate.connectionState
  return {
    ...appliedCandidate,
    repoPath: repo.path,
    repoId: repo.id,
    ...(localGitOptions ? { localGitOptions } : {}),
    connectionId: getGitHubRepoConnectionId(repo),
    executionHostId: repo.executionHostId ?? null,
    connectionState: repo.connectionId ? 'connected' : 'unknown'
  }
}

export function validateAutomaticPRRefreshCandidate(
  candidate: GitHubPRRefreshCandidate,
  store: Store,
  repos = store.getRepos()
):
  | { kind: 'ok'; candidate: GitHubPRRefreshCandidate }
  | { kind: 'skipped'; result: Extract<GitHubPRRefreshEnqueueResult, { kind: 'skipped' }> } {
  const result = validateRegisteredRepo(prRefreshCandidateQuery(candidate), repos)
  if (result.kind === 'denied') {
    const skippedReason = notePRRefreshValidationDenial({
      repoId: candidate.repoId,
      repoPath: candidate.repoPath,
      reason: result.reason
    })
    return { kind: 'skipped', result: { kind: 'skipped', skippedReason } }
  }
  return {
    kind: 'ok',
    candidate: applyRegisteredRepoToPRRefreshCandidate(store, result.repo, candidate)
  }
}
