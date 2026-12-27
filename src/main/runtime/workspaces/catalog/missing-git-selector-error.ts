import type { Repo } from '../../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import {
  getRepoExecutionHostId,
  getRepoSshConnectionId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { storedNameMatcher } from '../../../../shared/text/typed-name-normalization'
import {
  isWorktreeSelectorGitNotFoundData,
  WORKTREE_SELECTOR_GIT_NOT_FOUND_CAUSE
} from '../../../../shared/worktree/catalog/worktree-scan-failure'
import { isMissingGitBinaryError } from '../../../git/command-runner/process-capture/exec-error'
import { peekWorktreeCatalogFailure } from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { OrchestrationError } from '../../orchestration/orchestration-error'
import { runtimePathsEqual, type ResolvedWorktree } from './runtime-worktree-path-identity'
import { resolveWorktreeScanRuntime } from './runtime-worktree-scan-cache'
import {
  selectSingleWorktreeCandidate,
  WORKSPACE_SELECTOR_NOT_FOUND
} from './workspace-selector-candidates'

type MissingGitRepoMatch = {
  repo: Pick<Repo, 'id' | 'path' | 'displayName'>
  cause?: unknown
}

export class WorkspaceSelectorGitNotFoundError extends Error {
  readonly code = WORKSPACE_SELECTOR_NOT_FOUND
  readonly data: {
    cause: typeof WORKTREE_SELECTOR_GIT_NOT_FOUND_CAUSE
    repoId: string
    repoPath: string
  }
  readonly #additionalMatches: readonly MissingGitRepoMatch[]

  constructor(
    repo: Pick<Repo, 'id' | 'path' | 'displayName'>,
    cause?: unknown,
    additionalMatches: readonly MissingGitRepoMatch[] = []
  ) {
    super(
      `Orca cannot find Git on PATH to scan "${repo.displayName}" (${repo.path}). Install Git or add the existing Git executable's directory to PATH, then restart Orca.`,
      cause !== undefined ? { cause } : undefined
    )
    this.data = {
      cause: WORKTREE_SELECTOR_GIT_NOT_FOUND_CAUSE,
      repoId: repo.id,
      repoPath: repo.path
    }
    this.#additionalMatches = additionalMatches
  }

  /** Keeps this diagnostic within `allowedRepoIds`, returning a matching in-scope repo or null. */
  scopedToRepos(allowedRepoIds: ReadonlySet<string>): WorkspaceSelectorGitNotFoundError | null {
    if (allowedRepoIds.has(this.data.repoId)) {
      return this
    }
    const allowed = this.#additionalMatches.find((entry) => allowedRepoIds.has(entry.repo.id))
    return allowed ? new WorkspaceSelectorGitNotFoundError(allowed.repo, allowed.cause) : null
  }
}

export function isMissingGitSelectorError(error: unknown): boolean {
  if (error instanceof WorkspaceSelectorGitNotFoundError) {
    return true
  }
  return (
    error instanceof Error &&
    'data' in error &&
    isWorktreeSelectorGitNotFoundData((error as { data?: unknown }).data)
  )
}

const WORKER_START_FLAG_SUBJECTS: Readonly<Record<string, string>> = {
  '--worktree': 'workspace',
  '--repo': 'repo',
  '--terminal': 'terminal',
  '--from': 'terminal'
}

/** Enforces a caller's repository scope on missing-Git selector errors before they reach a client. */
export function scopeMissingGitSelectorError(
  error: unknown,
  allowedRepoIds: ReadonlySet<string>
): unknown {
  if (error instanceof WorkspaceSelectorGitNotFoundError) {
    return error.scopedToRepos(allowedRepoIds) ?? new Error(WORKSPACE_SELECTOR_NOT_FOUND)
  }
  if (!(error instanceof Error) || !('data' in error)) {
    return error
  }
  const data = (error as { data?: unknown }).data
  if (!isWorktreeSelectorGitNotFoundData(data)) {
    return error
  }
  const repoId =
    data && typeof data === 'object' && 'repoId' in data && typeof data.repoId === 'string'
      ? data.repoId
      : undefined
  if (repoId !== undefined && allowedRepoIds.has(repoId)) {
    return error
  }
  if (error instanceof OrchestrationError && data && typeof data === 'object') {
    const rest = Object.fromEntries(
      Object.entries(data).filter(
        ([key]) => key !== 'cause' && key !== 'repoId' && key !== 'repoPath'
      )
    )
    const hasRetry = typeof rest.retryOf === 'string'
    const flag = !hasRetry && typeof rest.flag === 'string' ? rest.flag : undefined
    const value = !hasRetry && typeof rest.value === 'string' ? rest.value : undefined
    const safeData = hasRetry
      ? Object.fromEntries(Object.entries(rest).filter(([key]) => key !== 'value'))
      : rest
    const sanitizedData = Object.keys(safeData).length > 0 ? safeData : undefined
    const subject = flag ? (WORKER_START_FLAG_SUBJECTS[flag] ?? 'workspace') : undefined
    const suffix =
      safeData.effectsApplied === false ? ' Nothing was started; no effects were applied.' : ''
    const message =
      flag && value && subject
        ? `No ${subject} matches ${flag} ${value}.${suffix}`
        : WORKSPACE_SELECTOR_NOT_FOUND
    return new OrchestrationError(WORKSPACE_SELECTOR_NOT_FOUND, message, sanitizedData)
  }
  return new Error(WORKSPACE_SELECTOR_NOT_FOUND)
}

export function isWorkspaceSelectorNotFoundError(error: unknown): boolean {
  return (
    error instanceof WorkspaceSelectorGitNotFoundError ||
    (error instanceof Error && error.message === WORKSPACE_SELECTOR_NOT_FOUND)
  )
}

function selectorTargetsRepo(selector: string, repo: Repo): boolean {
  if (selector.startsWith('id:')) {
    return splitWorktreeIdForFilesystem(selector.slice(3))?.repoId === repo.id
  }
  if (selector.startsWith('path:')) {
    return runtimePathsEqual(repo.path, selector.slice(5))
  }
  if (selector.startsWith('name:')) {
    return storedNameMatcher(selector.slice(5))(repo.displayName)
  }
  if (
    selector === 'active' ||
    selector === 'current' ||
    selector.startsWith('folder:') ||
    selector.startsWith('branch:') ||
    selector.startsWith('issue:') ||
    selector.startsWith('identity:')
  ) {
    return false
  }
  return (
    selector === repo.id ||
    splitWorktreeIdForFilesystem(selector)?.repoId === repo.id ||
    runtimePathsEqual(repo.path, selector)
  )
}

/**
 * When a selector names a registered local Git repo whose latest scan failed because Git was not
 * found on PATH, throw an actionable diagnostic instead of a bare `selector_not_found`.
 */
export function throwMissingGitSelectorErrorIfApplicable(
  store: RuntimeStore | null,
  selector: string,
  requiredHostId?: ExecutionHostId
): void {
  if (!store) {
    return
  }
  const matches: MissingGitRepoMatch[] = []
  for (const repo of store.getRepos()) {
    if (isFolderRepo(repo) || getRepoSshConnectionId(repo)) {
      continue
    }
    if (requiredHostId !== undefined && getRepoExecutionHostId(repo) !== requiredHostId) {
      continue
    }
    if (!selectorTargetsRepo(selector, repo)) {
      continue
    }
    const { runtimeKey } = resolveWorktreeScanRuntime(store, repo)
    const failure = peekWorktreeCatalogFailure(repo, runtimeKey)
    if (failure?.outcome.kind === 'failed' && isMissingGitBinaryError(failure.outcome.error)) {
      matches.push({ repo, cause: failure.outcome.error })
    }
  }
  if (matches.length > 0) {
    throw new WorkspaceSelectorGitNotFoundError(matches[0].repo, matches[0].cause, matches.slice(1))
  }
}

export function selectSingleWorktreeOrThrowMissingGit(
  store: RuntimeStore | null,
  selector: string,
  candidates: readonly ResolvedWorktree[],
  requiredHostId?: ExecutionHostId
): ResolvedWorktree {
  if (candidates.length === 0) {
    throwMissingGitSelectorErrorIfApplicable(store, selector, requiredHostId)
  }
  return selectSingleWorktreeCandidate(candidates)
}
