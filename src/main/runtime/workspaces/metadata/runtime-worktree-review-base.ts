import type { Repo } from '../../../../shared/repository/repo-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeGitHubWorktreeBaseArgs } from '../../integrations/github/runtime-github-worktree-base'
import type { RuntimeGitLabWorktreeBaseArgs } from '../../integrations/gitlab/runtime-gitlab-worktree-base'

export type RuntimeWorktreeReviewBaseHost = {
  getStore(): RuntimeStore | null
  resolveRepoSelector(selector: string): Promise<Repo>
}

export class RuntimeWorktreeReviewBase {
  constructor(private readonly host: RuntimeWorktreeReviewBaseHost) {}

  async resolveForPullRequest(args: RuntimeGitHubWorktreeBaseArgs) {
    const { resolveRuntimeGitHubWorktreeBase } =
      await import('../../integrations/github/runtime-github-worktree-base')
    return resolveRuntimeGitHubWorktreeBase(args, this.deps())
  }

  async resolveForMergeRequest(args: RuntimeGitLabWorktreeBaseArgs) {
    const { resolveRuntimeGitLabWorktreeBase } =
      await import('../../integrations/gitlab/runtime-gitlab-worktree-base')
    return resolveRuntimeGitLabWorktreeBase(args, this.deps())
  }

  private deps() {
    return {
      store: this.host.getStore(),
      resolveRepo: (selector: string) => this.host.resolveRepoSelector(selector)
    }
  }
}
