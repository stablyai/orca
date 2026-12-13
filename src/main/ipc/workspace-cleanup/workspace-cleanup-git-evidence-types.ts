import type {
  WorkspaceCleanupBlocker,
  WorkspaceCleanupHostedReviewEvidence,
  WorkspaceCleanupMergeEvidence
} from '../../../shared/workspace-cleanup/workspace-cleanup'
import type { WorktreeAtRiskLocalFiles } from '../../../shared/worktree/removal/at-risk-local-files'

export type WorkspaceCleanupGitEvidence = {
  clean: boolean | null
  upstreamAhead: number | null
  upstreamBehind: number | null
  checkedAt: number | null
  dirtyFileCount?: number | null
  merge?: WorkspaceCleanupMergeEvidence
  headOnRemote?: boolean
  atRiskLocalFiles: WorktreeAtRiskLocalFiles | null
  /** Live branch ref from `git status` (`''` when detached); absent when Git was not read. */
  branch?: string
  missingCheckout?: boolean
  blockers: WorkspaceCleanupBlocker[]
}

/** Reads of the checkout itself: status and the ignored-file listing. */
export type WorkspaceCleanupLocalGitEvidence = {
  clean: boolean
  upstreamAhead: number | null
  upstreamBehind: number | null
  checkedAt: number
  dirtyFileCount: number | null
  atRiskLocalFiles: WorktreeAtRiskLocalFiles
  /** Live branch ref from `git status` (`''` when detached). */
  branch?: string
  missingCheckout?: boolean
}

/** Reads that depend on other refs: the base, coordinator, review and remotes. */
export type WorkspaceCleanupRefGitEvidence = {
  merge?: WorkspaceCleanupMergeEvidence
  unpushed: 'unpushed-commits' | 'unknown-base' | null
  /** HEAD is reachable from a local remote-tracking ref (as of the last fetch). */
  headOnRemote?: boolean
}

export type WorkspaceCleanupGitEvidenceHalves = {
  local: WorkspaceCleanupLocalGitEvidence
  refs: WorkspaceCleanupRefGitEvidence
}

export type WorkspaceCleanupGitEvidenceParts = {
  /** Null when status could not be read. */
  readLocal: () => Promise<WorkspaceCleanupLocalGitEvidence | null>
  readRefs: (
    local: WorkspaceCleanupLocalGitEvidence,
    knownIdentity?: WorkspaceCleanupHostedReviewEvidence
  ) => Promise<WorkspaceCleanupRefGitEvidence>
}

/** `'deferred'`: a budgeted pass left this row's read for later, so it has no evidence yet. */
export type WorkspaceCleanupGitEvidenceReader = (
  parts: WorkspaceCleanupGitEvidenceParts
) => Promise<WorkspaceCleanupGitEvidenceHalves | 'deferred' | null>
