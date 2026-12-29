import type { Repo } from '#shared/repository/repo-types'
import type { GitAdmissionTier } from '#shared/rpc-contract/source-control/git-admission-tier-params'
import {
  getLocalProjectGhExecOptions,
  type LocalProjectGhExecOptions
} from '../../../workspaces/execution-host/project-runtime-git-options'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { ResolvedWorktree } from '../catalog/runtime-worktree-path-identity'

export type HostedReviewCheckoutSources = {
  requireStore(): RuntimeStore
  resolveRepo(selector: string): Promise<Repo>
  resolveGitWorktree(selector: string): Promise<ResolvedWorktree>
}

/** The checkout a hosted review reads, and how git and gh run in it. */
export class HostedReviewCheckouts {
  constructor(private readonly sources: HostedReviewCheckoutSources) {}

  async targetOf(args: {
    repoSelector: string
    worktreeSelector?: string
  }): Promise<{ repo: Repo; repoPath: string; baseRef?: string }> {
    const repo = await this.sources.resolveRepo(args.repoSelector)
    if (!args.worktreeSelector) {
      return { repo, repoPath: repo.path }
    }
    const worktree = await this.sources.resolveGitWorktree(args.worktreeSelector)
    if (worktree.repoId !== repo.id) {
      throw new Error('Access denied: worktree does not belong to repository')
    }
    return { repo, repoPath: worktree.path, baseRef: worktree.baseRef }
  }

  executionOptions(repo: Repo, admissionTier?: GitAdmissionTier) {
    const localGitExecOptions = {
      ...this.localGitOptionArgs(repo)[0],
      ...(admissionTier && { admissionTier })
    }
    return Object.keys(localGitExecOptions).length > 0 ? { localGitExecOptions } : undefined
  }

  /** The trailing options argument of a git call, or none when the repo runs with the defaults. */
  localGitOptionArgs(repo: Repo): [] | [LocalProjectGhExecOptions] {
    const options = getLocalProjectGhExecOptions(this.sources.requireStore(), repo)
    return Object.keys(options).length > 0 ? [options] : []
  }
}
