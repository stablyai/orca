import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../shared/repository/repo-types'
import { storedNameMatcher } from '../../../../shared/text/typed-name-normalization'
import {
  getRepoIdFromWorktreeId,
  splitWorktreeIdForFilesystem
} from '../../../../shared/worktree/id'
import { worktreeMetaIdentityKey } from '../../../../shared/worktree/identity'
import { isMissingGitBinaryError } from '../../../git/command-runner/process-capture/exec-error'
import { readAllWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import { peekWorktreeCatalogFailure } from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import { getLocalProjectWorktreeGitOptionsForRuntime } from '../../../workspaces/execution-host/project-runtime-git-options'
import { wslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { runtimePathsEqual, type ResolvedWorktree } from './runtime-worktree-path-identity'
import { resolveWorktreeScanRuntime } from './runtime-worktree-scan-cache'
import { selectSingleWorktreeCandidate } from './workspace-selector-candidates'

export const WORKSPACE_GIT_NOT_FOUND_CODE = 'git_not_found'

const MISSING_GIT_NEXT_STEP =
  "Install Git or add the existing Git executable's directory to PATH, then restart Orca."

export function formatWorkspaceGitNotFoundMessage(repoPath: string, selector: string): string {
  return `Git was not found on PATH while scanning "${repoPath}" for workspace selector "${selector}". ${MISSING_GIT_NEXT_STEP}`
}

export class WorkspaceGitNotFoundError extends Error {
  readonly code = WORKSPACE_GIT_NOT_FOUND_CODE
  readonly data: {
    selector: string
    repoId: string
    repoPath: string
    nextSteps: string[]
  }

  constructor(selector: string, repo: Pick<Repo, 'id' | 'path'>) {
    super(formatWorkspaceGitNotFoundMessage(repo.path, selector))
    this.name = 'WorkspaceGitNotFoundError'
    this.data = {
      selector,
      repoId: repo.id,
      repoPath: repo.path,
      nextSteps: [MISSING_GIT_NEXT_STEP]
    }
  }
}

function selectorTargetsRepo(
  store: RuntimeStore,
  repo: Repo,
  selector: string,
  explicitWorktreeId?: string | null
): boolean {
  if (selector.startsWith('id:')) {
    const worktreeId = explicitWorktreeId ?? selector.slice(3)
    return repo.id === getRepoIdFromWorktreeId(worktreeId)
  }
  const metas = () => readAllWorktreeMetaForHost(store, LOCAL_EXECUTION_HOST_ID, repo.id)
  if (selector.startsWith('path:')) {
    const targetPath = selector.slice(5)
    if (runtimePathsEqual(repo.path, targetPath)) {
      return true
    }
    return Object.keys(metas()).some((worktreeId) => {
      const parsed = splitWorktreeIdForFilesystem(worktreeId)
      return (
        parsed?.worktreePath !== undefined && runtimePathsEqual(parsed.worktreePath, targetPath)
      )
    })
  }
  if (selector.startsWith('name:')) {
    const matchesName = storedNameMatcher(selector.slice(5))
    return (
      matchesName(repo.displayName) ||
      Object.values(metas()).some((meta) => matchesName(meta.displayName))
    )
  }
  if (selector.startsWith('identity:')) {
    const identityKey = selector.slice('identity:'.length)
    return Object.entries(metas()).some(
      ([worktreeId, meta]) =>
        worktreeMetaIdentityKey(worktreeId, {
          instanceId: meta.instanceId,
          hostId: meta.hostId ?? LOCAL_EXECUTION_HOST_ID
        }) === identityKey
    )
  }
  const matchesName = storedNameMatcher(selector)
  if (
    repo.id === selector ||
    splitWorktreeIdForFilesystem(selector)?.repoId === repo.id ||
    runtimePathsEqual(repo.path, selector) ||
    matchesName(repo.displayName)
  ) {
    return true
  }
  return Object.entries(metas()).some(([worktreeId, meta]) => {
    if (worktreeId === selector || matchesName(meta.displayName)) {
      return true
    }
    const parsed = splitWorktreeIdForFilesystem(worktreeId)
    return parsed?.worktreePath !== undefined && runtimePathsEqual(parsed.worktreePath, selector)
  })
}

/** Throw git_not_found when a selector misses only because a targeted local Git repo could not spawn Git. */
export function throwIfMissingGitForSelector(
  store: RuntimeStore | null | undefined,
  selector: string,
  requiredHostId?: ExecutionHostId,
  explicitWorktreeId?: string | null
): void {
  if (
    !store ||
    (requiredHostId !== undefined && requiredHostId !== LOCAL_EXECUTION_HOST_ID) ||
    selector === 'active' ||
    selector.startsWith('folder:') ||
    selector.startsWith('branch:') ||
    selector.startsWith('issue:')
  ) {
    return
  }
  for (const repo of store.getRepos()) {
    if (isFolderRepo(repo) || getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
      continue
    }
    if (!selectorTargetsRepo(store, repo, selector, explicitWorktreeId)) {
      continue
    }
    const { projectRuntime, runtimeKey } = resolveWorktreeScanRuntime(store, repo)
    if (projectRuntime?.status === 'repair-required') {
      continue
    }
    const gitOptions = getLocalProjectWorktreeGitOptionsForRuntime(repo, projectRuntime)
    if (gitOptions.wslDistro || wslDistroForPath(repo.path)) {
      continue
    }
    const failure = peekWorktreeCatalogFailure(repo, runtimeKey)
    if (failure?.outcome.kind === 'failed' && isMissingGitBinaryError(failure.outcome.error)) {
      throw new WorkspaceGitNotFoundError(selector, repo)
    }
  }
}

export function selectWorktreeCandidateOrThrowMissingGit(
  store: RuntimeStore | null | undefined,
  candidates: readonly ResolvedWorktree[],
  selector: string,
  requiredHostId?: ExecutionHostId,
  explicitWorktreeId?: string | null
): ResolvedWorktree {
  if (candidates.length === 0) {
    throwIfMissingGitForSelector(store, selector, requiredHostId, explicitWorktreeId)
  }
  return selectSingleWorktreeCandidate(candidates)
}
