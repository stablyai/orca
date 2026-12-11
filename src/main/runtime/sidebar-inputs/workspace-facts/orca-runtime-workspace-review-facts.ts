import { OrcaRuntimeWithWorkspaceTabObservers } from './orca-runtime-workspace-tab-observers'
import {
  buildWorkspaceReviewFacts,
  type WorkspaceReviewFactsSnapshot
} from '../../../../shared/sidebar-list/feed-facts/workspace-review-facts'

/** Read host-persisted PR facts on demand; windows save cache updates within a second, while orcad uses its existing profile. */
export abstract class OrcaRuntimeWithWorkspaceReviewFacts extends OrcaRuntimeWithWorkspaceTabObservers {
  async getWorkspaceReviewFacts(): Promise<WorkspaceReviewFactsSnapshot> {
    if (!this.store) {
      return { facts: {} }
    }
    const { worktrees } = await this.listResolvedWorktreeSnapshot()
    return {
      facts: buildWorkspaceReviewFacts(
        worktrees,
        this.store.getRepos(),
        this.store.getGitHubCache().pr
      )
    }
  }
}
