import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { PRCacheView } from '../../../shared/sidebar-list/feed-facts/workspace-review-facts'
import type { Worktree } from '../../../shared/worktree/types'
import type { WorkspaceCleanupGiteaReviews } from '../../workspaces/cleanup/workspace-cleanup-gitea-review'
import type {
  WorkspaceCleanupGitEvidenceHalves,
  WorkspaceCleanupGitEvidenceParts
} from './workspace-cleanup-git-evidence'
import type { WorkspaceCleanupRepoRefs } from './workspace-cleanup-merge-evidence'

/** `'deferred'`: no evidence this pass, the row's Git read waits for a later pass's budget. */
export type WorkspaceCleanupEvidenceRead = WorkspaceCleanupGitEvidenceHalves | 'deferred' | null

export type WorkspaceCleanupRepoEvidenceReuse = {
  read: (
    worktree: Worktree,
    coordinatorBranch: string | null | undefined,
    parts: WorkspaceCleanupGitEvidenceParts
  ) => Promise<WorkspaceCleanupEvidenceRead>
  /** The checkout's filesystem stopped answering: read the repo's remaining rows fresh. */
  markFilesystemStalled: () => void
}

export type WorkspaceCleanupGitEvidencePass = {
  forRepo: (
    repo: Repo,
    prCache: PRCacheView<PRInfo>,
    repoRefs: WorkspaceCleanupRepoRefs,
    signal?: AbortSignal,
    giteaReviews?: WorkspaceCleanupGiteaReviews
  ) => WorkspaceCleanupRepoEvidenceReuse
  /** Keeps only rows this pass kept, so a would-remove row is always re-read. */
  commit: (keptWorktreeIds: Iterable<string>) => void
  /** False on user-asked runs (`run-now`, `cli`) so cold usage-limit reads are not throttled. */
  reusesEvidence?: boolean
}
