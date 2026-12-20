import type { Repo } from '../../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import {
  getRepoExecutionHostId,
  getRepoSshConnectionId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { storedNameMatcher } from '../../../../shared/text/typed-name-normalization'
import { WORKTREE_SELECTOR_GIT_NOT_FOUND_CAUSE } from '../../../../shared/worktree/catalog/worktree-scan-failure'
import { isMissingGitBinaryError } from '../../../git/command-runner/process-capture/exec-error'
import { peekWorktreeCatalogFailure } from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { runtimePathsEqual, type ResolvedWorktree } from './runtime-worktree-path-identity'
import { resolveWorktreeScanRuntime } from './runtime-worktree-scan-cache'
import {
  selectSingleWorktreeCandidate,
  WORKSPACE_SELECTOR_NOT_FOUND
} from './workspace-selector-candidates'

export class WorkspaceSelectorGitNotFoundError extends Error {
  readonly code = WORKSPACE_SELECTOR_NOT_FOUND
  readonly data: {
    cause: typeof WORKTREE_SELECTOR_GIT_NOT_FOUND_CAUSE
    repoId: string
    repoPath: string
  }

  constructor(repo: Pick<Repo, 'id' | 'path' | 'displayName'>, cause?: unknown) {
    super(
      `Orca cannot find Git on PATH to scan "${repo.displayName}" (${repo.path}). Install Git or add the existing Git executable's directory to PATH, then restart Orca.`,
      cause !== undefined ? { cause } : undefined
    )
    this.data = {
      cause: WORKTREE_SELECTOR_GIT_NOT_FOUND_CAUSE,
      repoId: repo.id,
      repoPath: repo.path
    }
  }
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
      throw new WorkspaceSelectorGitNotFoundError(repo, failure.outcome.error)
    }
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
