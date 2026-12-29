import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  getLocalPathOpenOwnerForRoute,
  isRevealOrEditorOpenBlocked,
  showLocalPathOpenBlockedToast
} from '@/lib/files/os-open/local-path-open-guard'
import { showOpenFailureToast } from '@/components/sidebar/workspace-actions/open/worktree-open-failure-toast'
import {
  getRepoExecutionHostId,
  getRepoSshConnectionId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'

export type RepoFolderOpenTarget =
  | {
      readonly blocked: false
      readonly repo: Repo
      readonly owner: ExecutionHostId
      readonly path: string
    }
  | {
      readonly blocked: true
      readonly repo: Repo
      readonly owner: ExecutionHostId | 'unresolved'
      readonly path: string
    }

export function getRepoLocalPathOpenOwner(
  repo: Pick<Repo, 'connectionId' | 'executionHostId'>
): ExecutionHostId | 'unresolved' {
  const parsed = parseExecutionHostId(getRepoExecutionHostId(repo))
  if (!parsed) {
    return 'unresolved'
  }
  if (parsed.kind === 'runtime') {
    return getLocalPathOpenOwnerForRoute({
      runtimeEnvironmentId: parsed.environmentId,
      connectionId: getRepoSshConnectionId(repo)
    })
  }
  if (parsed.kind === 'ssh') {
    return getLocalPathOpenOwnerForRoute({ connectionId: parsed.targetId })
  }
  return LOCAL_EXECUTION_HOST_ID
}

function evaluateCandidate(candidate: Repo): RepoFolderOpenTarget {
  const owner = getRepoLocalPathOpenOwner(candidate)
  const trimmedPath = candidate.path.trim()
  if (
    !trimmedPath ||
    owner === 'unresolved' ||
    isWebClientLocation() ||
    isRevealOrEditorOpenBlocked(owner)
  ) {
    return { blocked: true, repo: candidate, owner, path: candidate.path }
  }
  return { blocked: false, repo: candidate, owner, path: trimmedPath }
}

/**
 * Resolves the folder target to open for a sidebar project header. For multi-host merged headers,
 * keeps the primary repo when openable and otherwise falls back to a local (or Windows-reachable WSL) copy.
 */
export function resolveRepoFolderOpenTarget(
  repo: Repo,
  hostRepos?: ReadonlyMap<string, Repo>
): RepoFolderOpenTarget {
  const primary = evaluateCandidate(repo)
  if (!primary.blocked || !hostRepos || hostRepos.size === 0 || isWebClientLocation()) {
    return primary
  }

  let fallback: Extract<RepoFolderOpenTarget, { blocked: false }> | null = null
  for (const candidate of hostRepos.values()) {
    if (candidate === repo) {
      continue
    }
    const evaluated = evaluateCandidate(candidate)
    if (evaluated.blocked) {
      continue
    }
    if (evaluated.owner === LOCAL_EXECUTION_HOST_ID) {
      return evaluated
    }
    fallback ??= evaluated
  }
  return fallback ?? primary
}

export async function openRepoFolderInFileManager(
  repo: Repo,
  hostRepos?: ReadonlyMap<string, Repo>
): Promise<void> {
  const target = resolveRepoFolderOpenTarget(repo, hostRepos)
  if (target.blocked) {
    showLocalPathOpenBlockedToast()
    return
  }
  const result = await window.api.shell.openDirectory(target.path, target.owner)
  if (!result.ok) {
    showOpenFailureToast(result, false)
  }
}
