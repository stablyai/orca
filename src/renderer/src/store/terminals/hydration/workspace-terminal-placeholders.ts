import { markUnlistedSessionWorkspace } from './unlisted-session-workspaces'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import '../../../../../shared/orca-profiles/constants'
import { DEFAULT_REPO_BADGE_COLOR } from '../../../../../shared/repository/appearance/repo-badge-color'
import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { repoRowOwnerStamp } from './workspace-terminal-ssh-placeholders'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { splitWorktreeIdForFilesystem } from '../../../../../shared/worktree/id'

export function getPathDisplayName(path: string, fallback: string): string {
  const normalized = path.trim().replace(/[\\/]+$/g, '')
  const basename = normalized.split(/[\\/]/).findLast(Boolean)?.trim()
  return basename || fallback
}

function runtimePlaceholderOwner(
  repos: readonly Repo[],
  repoId: string,
  hostId: ExecutionHostId
): Pick<Worktree, 'hostId' | 'runtimeOwnerEnvironmentId'> {
  const row = repos.find((repo) => repo.id === repoId && getRepoExecutionHostId(repo) === hostId)
  return row ? repoRowOwnerStamp(row) : { hostId }
}

export function buildRuntimeSessionPlaceholders({
  repos,
  runtimeHostIdByWorkspaceSessionKey,
  worktreesByRepo,
  repoCatalogSource = () => null
}: {
  repos: readonly Repo[]
  runtimeHostIdByWorkspaceSessionKey: Record<string, ExecutionHostId>
  worktreesByRepo: Record<string, Worktree[]>
  /** Where the host's whole project list in `repos` came from; null while none has landed. */
  repoCatalogSource?: (hostId: ExecutionHostId) => 'live' | 'saved' | null
}): {
  repos: readonly Repo[]
  worktreesByRepo: Record<string, Worktree[]>
  /** Session keys whose host's live list lacks their project: their bindings are not restored. */
  staleSessionKeys: string[]
} {
  const staleSessionKeys: string[] = []
  // Hydration writes these directly; copy only on change to avoid rerendering every whole-array/map selector.
  let nextRepos: readonly Repo[] = repos
  let nextWorktreesByRepo = worktreesByRepo
  for (const workspaceSessionKey of Object.keys(runtimeHostIdByWorkspaceSessionKey)) {
    const hostId = runtimeHostIdByWorkspaceSessionKey[workspaceSessionKey]
    if (parseExecutionHostId(hostId)?.kind !== 'runtime') {
      continue
    }
    const workspaceScope = parseWorkspaceKey(workspaceSessionKey)
    if (workspaceScope?.type === 'folder') {
      continue
    }
    const worktreeId =
      workspaceScope?.type === 'worktree' ? workspaceScope.worktreeId : workspaceSessionKey
    // Strip ::workspace:<uuid> so Git receives a real cwd.
    const parsed = splitWorktreeIdForFilesystem(worktreeId)
    if (!parsed) {
      continue
    }
    const listed = nextRepos.some(
      (repo) => repo.id === parsed.repoId && getRepoExecutionHostId(repo) === hostId
    )
    const source = listed ? null : repoCatalogSource(hostId)
    // Only the host's live list proves the project gone (a replaced WSL distro): drop the binding.
    if (source === 'live') {
      staleSessionKeys.push(workspaceSessionKey)
      continue
    }
    const existingRepo = nextRepos.some((repo) => repo.id === parsed.repoId)
    // A saved list may be stale: keep the workspace (its owner routes saves) but no `addedAt: 0` row.
    if (!existingRepo && source !== 'saved') {
      // Why: remote catalogs load after hydration but host-split session writes need owner metadata; skip if the repo id already exists to avoid duplicates.
      nextRepos = [
        ...nextRepos,
        {
          id: parsed.repoId,
          path: parsed.worktreePath,
          displayName: getPathDisplayName(parsed.worktreePath, parsed.repoId),
          badgeColor: DEFAULT_REPO_BADGE_COLOR,
          addedAt: 0,
          connectionId: null,
          executionHostId: hostId
        }
      ]
    }
    const current = nextWorktreesByRepo[parsed.repoId] ?? []
    if (current.some((worktree) => worktree.id === worktreeId)) {
      continue
    }
    const placeholder: Worktree = {
      id: worktreeId,
      repoId: parsed.repoId,
      ...runtimePlaceholderOwner(nextRepos, parsed.repoId, hostId),
      displayName: getPathDisplayName(parsed.worktreePath, parsed.repoId),
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      linkedGitLabMR: null,
      linkedGitLabIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0,
      path: parsed.worktreePath,
      head: '',
      branch: '',
      isBare: false,
      isMainWorktree: false
    }
    nextWorktreesByRepo =
      nextWorktreesByRepo === worktreesByRepo ? { ...worktreesByRepo } : nextWorktreesByRepo
    if (source === 'saved') {
      markUnlistedSessionWorkspace(placeholder)
    }
    nextWorktreesByRepo[parsed.repoId] = [...current, placeholder]
  }
  return { repos: nextRepos, worktreesByRepo: nextWorktreesByRepo, staleSessionKeys }
}
