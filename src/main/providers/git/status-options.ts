import type { GitStatusOrigin } from '../../../shared/git/status/git-status-origin'
import type { GitPushTarget } from '../../../shared/worktree/types'

export type GitProviderStatusOptions = {
  origin?: GitStatusOrigin
  admissionTier?: 'interactive' | 'status' | 'background'
  includeIgnored?: boolean
  includeLineStats?: boolean
  includeUpstreamStatus?: boolean
  bypassEffectiveUpstreamNegativeCache?: boolean
  reuseLineStats?: boolean
  /** Merge-base OID to measure the branch line total against; omit to skip the work. */
  branchLineTotalMergeBase?: string
  /** Explicit publish target to measure upstreamStatus against when tracking differs or is unset. */
  pushTarget?: GitPushTarget
  signal?: AbortSignal
}
