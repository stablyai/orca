import type { Repo } from '../../../../../shared/repository/repo-types'
import { getRepoMainWorktreeId } from '../../../../../shared/worktree/id'
import type { Worktree } from '../../../../../shared/worktree/types'

/** A host's workspaces can only be forgotten here (this app's main serves no ssh: host); empty hosts need no workspace choice. */
export type SshHostRemoveResolution = {
  targetId: string
  /** Include roots even if another window forgets a project before Main starts. */
  workspaceWorktreeIds: string[]
  /** Repo ids whose main/root workspace lives on this host. */
  hostRepoIds: string[]
  workspaceCount: number
}

export function resolveSshHostRemoval(args: {
  targetId: string
  repos: readonly Repo[]
  worktrees: readonly Pick<Worktree, 'id' | 'repoId' | 'isMainWorktree'>[]
}): SshHostRemoveResolution {
  const roots = new Map<string, string>()
  for (const repo of args.repos) {
    if (repo.connectionId?.trim() === args.targetId) {
      roots.set(repo.id, getRepoMainWorktreeId(repo))
    }
  }
  const ids = new Set(roots.values())
  for (const worktree of args.worktrees) {
    if (roots.has(worktree.repoId) && !worktree.isMainWorktree) {
      ids.add(worktree.id)
    }
  }
  return {
    targetId: args.targetId,
    workspaceWorktreeIds: [...ids],
    hostRepoIds: [...roots.keys()],
    workspaceCount: ids.size
  }
}
