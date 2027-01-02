import { getRepoExecutionHostId, parseExecutionHostId } from '#shared/execution-host/execution-host'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import type { Repo } from '#shared/repository/repo-types'
import { findDuplicateIds } from '@/lib/workspace/ownership/unified-tab-host-ownership'

/** Names of projects and, under their folder workspaces' repo id, of project groups. */
export function collectRepoDisplayNames(
  repos: readonly Repo[],
  projectGroups: readonly ProjectGroup[]
): Map<string, string> {
  const names = new Map<string, string>()
  for (const repo of repos) {
    const display = repo.displayName?.trim()
    if (display) {
      names.set(repo.id, display)
    }
  }
  const ambiguousGroupIds = findDuplicateIds(projectGroups)
  for (const group of projectGroups) {
    if (!ambiguousGroupIds.has(group.id)) {
      names.set(`folder-workspace:${group.id}`, group.name)
    }
  }
  return names
}

/** Use execution-host metadata for SSH status; an absent sample cannot establish remoteness. */
export function collectRepoConnectionIds(repos: readonly Repo[]): Map<string, string | null> {
  const connectionIds = new Map<string, string | null>()
  for (const repo of repos) {
    connectionIds.set(repo.id, repo.connectionId ?? null)
  }
  return connectionIds
}

/** Why: runtime-hosted repos have no local samples or killable sessions; their rows come only from that server's own samples. */
export function collectRepoRuntimeHostIds(
  repos: readonly Repo[],
  shownServerHostId: string | null
): Map<string, string> {
  const hostIds = new Map<string, string>()
  const repoIdsHere = new Set<string>()
  for (const repo of repos) {
    const parsed = parseExecutionHostId(getRepoExecutionHostId(repo))
    if (parsed?.kind === 'runtime') {
      hostIds.set(repo.id, parsed.id)
    } else {
      repoIdsHere.add(repo.id)
    }
  }
  // Why: a paired server can register the same repo id; this computer's samples belong to its own row.
  if (!shownServerHostId) {
    for (const repoId of repoIdsHere) {
      hostIds.delete(repoId)
    }
  }
  return hostIds
}
