import type { WorktreeOccurrencePlan } from '../../../../../../shared/sidebar-list/lineage/worktree-occurrence-plan'
import { PINNED_GROUP_KEY } from '../../../../../../shared/sidebar-list/sections/group-keys'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'

export type PinnedWorkspaceCandidate = {
  key: string
  worktree: Worktree
  executionHostId: ExecutionHostId
  repo: Repo | undefined
}

function resolveCandidateRepo(args: {
  worktree: Worktree
  repos: readonly Repo[]
  repoMap: ReadonlyMap<string, Repo>
}): Repo | undefined {
  const { worktree, repos, repoMap } = args
  // Match the feed owner rule: an unqualified row belongs to this computer.
  const hostId = worktree.hostId ?? LOCAL_EXECUTION_HOST_ID
  const hostRepo = repos.find(
    (repo) => repo.id === worktree.repoId && getRepoExecutionHostId(repo) === hostId
  )
  if (worktree.hostId) {
    const fallback = repoMap.get(worktree.repoId)
    return (
      hostRepo ??
      (fallback && getRepoExecutionHostId(fallback) === worktree.hostId ? fallback : undefined)
    )
  }
  return hostRepo ?? repoMap.get(worktree.repoId)
}

/** Pinned section members, including folder workspaces and descendants that follow a pinned ancestor. */
export function getPinnedWorkspaceCandidates(args: {
  occurrencePlan: WorktreeOccurrencePlan<Worktree>
  repoMap: ReadonlyMap<string, Repo>
  repos: readonly Repo[]
  defaultHostId: ExecutionHostId
}): PinnedWorkspaceCandidate[] {
  const occurrences = args.occurrencePlan.bySection.get(PINNED_GROUP_KEY) ?? []
  const candidates: PinnedWorkspaceCandidate[] = []
  const seen = new Set<string>()
  for (const occurrence of occurrences) {
    const worktree = occurrence.row
    const repo = resolveCandidateRepo({
      worktree,
      repos: args.repos,
      repoMap: args.repoMap
    })
    const executionHostId =
      worktree.hostId ?? (repo ? getRepoExecutionHostId(repo) : args.defaultHostId)
    const key = `${executionHostId}|${worktree.id}`
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    candidates.push({ key, worktree, executionHostId, repo })
  }
  return candidates
}
