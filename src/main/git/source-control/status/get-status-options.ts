import type { SharedLinkOptions } from '../../worktrees/content-paths/worktree-symlink-detection'
import type { GitPushTarget } from '../../../../shared/worktree/types'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'

export type GetStatusOptions = GitRuntimeOptions &
  SharedLinkOptions & {
    includeIgnored?: boolean
    includeLineStats?: boolean
    includeUpstreamStatus?: boolean
    reuseLineStats?: boolean
    /** Omit to hide the branch chip and skip its ranged diff. */
    branchLineTotalMergeBase?: string
    /** Keep this many entries (plus up to as many staged and as many conflicted index rows past them) and mark didHitLimit; defaults to DEFAULT_GIT_STATUS_LIMIT, 0 disables. */
    limit?: number
    bypassEffectiveUpstreamNegativeCache?: boolean
    /** Explicit publish target to measure upstreamStatus against when tracking differs or is unset. */
    pushTarget?: GitPushTarget
  }
