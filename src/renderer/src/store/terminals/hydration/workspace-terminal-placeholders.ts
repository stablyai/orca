import type { Repo } from '../../../../../shared/repository/repo-types'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import type { HostRepoCatalogSnapshotRepo } from '#shared/execution-host/host-repo-catalog-snapshot'
import type { Worktree } from '../../../../../shared/worktree/types'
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
  isRepoUnlisted = () => false,
  getSavedRepo
}: {
  repos: readonly Repo[]
  runtimeHostIdByWorkspaceSessionKey: Record<string, ExecutionHostId>
  worktreesByRepo: Record<string, Worktree[]>
  /** The host's project list (live or saved) lacks a project that `repos` has no row for. */
  isRepoUnlisted?: (hostId: ExecutionHostId, repoId: string) => boolean
  /** Saved catalog row for an unreached host so offline placeholders keep name and group membership. */
  getSavedRepo?: (
    hostId: ExecutionHostId,
    repoId: string
  ) => HostRepoCatalogSnapshotRepo | undefined
}): {
  repos: readonly Repo[]
  worktreesByRepo: Record<string, Worktree[]>
} {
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
    const existingRepo = nextRepos.some((repo) => repo.id === parsed.repoId)
    // A known list lacking the project keeps the workspace (its owner routes saves) but no `addedAt: 0` row.
    if (!existingRepo && !isRepoUnlisted(hostId, parsed.repoId)) {
      const saved = getSavedRepo?.(hostId, parsed.repoId)
      // Why: remote catalogs load after hydration but host-split session writes need owner metadata; skip if the repo id already exists to avoid duplicates.
      nextRepos = [
        ...nextRepos,
        {
          id: parsed.repoId,
          path: saved?.path ?? parsed.worktreePath,
          displayName: saved?.displayName ?? getPathDisplayName(parsed.worktreePath, parsed.repoId),
          badgeColor: saved?.badgeColor ?? DEFAULT_REPO_BADGE_COLOR,
          addedAt: 0,
          connectionId: saved?.connectionId ?? null,
          executionHostId: hostId,
          ...(saved?.kind ? { kind: saved.kind } : {}),
          ...(saved?.projectGroupId !== undefined ? { projectGroupId: saved.projectGroupId } : {}),
          ...(saved?.projectGroupOrder !== undefined
            ? { projectGroupOrder: saved.projectGroupOrder }
            : {})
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
    nextWorktreesByRepo[parsed.repoId] = [...current, placeholder]
  }
  return { repos: nextRepos, worktreesByRepo: nextWorktreesByRepo }
}

/** Hydrate only the saved remote groups (and ancestor chain) referenced by offline placeholder repos. */
export function withPlaceholderProjectGroups(
  currentGroups: readonly ProjectGroup[],
  repos: readonly Repo[],
  getSavedGroups: (hostId: ExecutionHostId) => readonly ProjectGroup[] | undefined,
  hasLiveGroups: (hostId: ExecutionHostId) => boolean = () => false
): readonly ProjectGroup[] {
  const neededGroupIdsByHost = new Map<ExecutionHostId, Set<string>>()
  for (const repo of repos) {
    if (!repo.projectGroupId) {
      continue
    }
    const hostId = getRepoExecutionHostId(repo)
    if (parseExecutionHostId(hostId)?.kind !== 'runtime' || hasLiveGroups(hostId)) {
      continue
    }
    let ids = neededGroupIdsByHost.get(hostId)
    if (!ids) {
      ids = new Set()
      neededGroupIdsByHost.set(hostId, ids)
    }
    ids.add(repo.projectGroupId)
  }
  if (neededGroupIdsByHost.size === 0) {
    return currentGroups
  }
  const present = new Set(
    currentGroups.map((group) => JSON.stringify([getRepoExecutionHostId(group), group.id]))
  )
  const added: ProjectGroup[] = []
  for (const [hostId, neededIds] of neededGroupIdsByHost) {
    const saved = getSavedGroups(hostId)
    if (!saved?.length) {
      continue
    }
    const byId = new Map(saved.map((group) => [group.id, group]))
    const toInclude = new Set<string>()
    for (const startId of neededIds) {
      let currentId: string | null = startId
      while (currentId && !toInclude.has(currentId)) {
        const group = byId.get(currentId)
        if (!group) {
          break
        }
        toInclude.add(currentId)
        currentId = group.parentGroupId
      }
    }
    for (const group of saved) {
      if (!toInclude.has(group.id)) {
        continue
      }
      const key = JSON.stringify([getRepoExecutionHostId(group), group.id])
      if (!present.has(key)) {
        present.add(key)
        added.push(group)
      }
    }
  }
  return added.length > 0 ? [...currentGroups, ...added] : currentGroups
}
