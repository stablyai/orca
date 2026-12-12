import { OrcaRuntimeWithWorkspaceReviewFacts } from './orca-runtime-workspace-review-facts'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { worktreeIdsEqual } from '../../../../shared/worktree/id'
import type { WorkspaceLiveContent } from '../../../../shared/sidebar-list/feed-facts/workspace-live-content'
import { runtimeVisibleRepos } from '../../workspaces/catalog/runtime-visible-catalog'
import { DetectedCheckoutsProducer } from '../workspace-rows/detected-checkouts-producer'
import { WorkspaceLiveContentProducer } from './workspace-live-content-producer'

/** Two producers published for readers still to come: detected checkouts and live terminal content. */
export abstract class OrcaRuntimeWithDetectedCheckoutsAndLiveContent extends OrcaRuntimeWithWorkspaceReviewFacts {
  readonly detectedCheckouts = new DetectedCheckoutsProducer({
    repos: () => runtimeVisibleRepos(this.store).filter((repo) => !isFolderRepo(repo)),
    listDetected: (repo) => this.listDetectedWorktreesForResolvedRepo(repo),
    onClientEvent: (listener, options) => this.onClientEvent(listener, options)
  })
  readonly workspaceLiveContent = new WorkspaceLiveContentProducer((worktreeId) =>
    this.readWorkspaceLiveContent(worktreeId)
  )

  constructor(...args: ConstructorParameters<typeof OrcaRuntimeWithWorkspaceReviewFacts>) {
    super(...args)
    this.workspaceActivityFacts.onWorkspaceRefreshed((worktreeId) =>
      this.workspaceLiveContent.refresh(worktreeId)
    )
  }

  private readWorkspaceLiveContent(worktreeId: string): WorkspaceLiveContent {
    let hasAttachedPty = false
    for (const group of this.leavesByPtyId.values()) {
      for (const leaf of group) {
        if (leaf.connected && worktreeIdsEqual(leaf.worktreeId, worktreeId)) {
          hasAttachedPty = true
          break
        }
      }
      if (hasAttachedPty) {
        break
      }
    }
    return {
      liveTerminalCount: this.getLivePtyIdsForWorktree(worktreeId, 'host').size,
      hasAttachedPty
    }
  }
}
