import type { GitPushTarget } from '../../../../shared/worktree/types'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import type { GitStatusOrigin } from '#shared/git/status/git-status-origin'

export type GetStatusOptions = GitRuntimeOptions & {
  origin?: GitStatusOrigin
  includeIgnored?: boolean
  includeLineStats?: boolean
  /** False runs no extra Git for it; upstreamStatus is then set only when porcelain settles it. */
  includeUpstreamStatus?: boolean
  reuseLineStats?: boolean
  /** Omit to hide the branch chip and skip its ranged diff. */
  branchLineTotalMergeBase?: string
  /** Keep this many entries (plus up to as many staged and as many conflicted index rows past them) and mark didHitLimit; defaults to DEFAULT_GIT_STATUS_LIMIT, 0 disables. */
  limit?: number
  bypassEffectiveUpstreamNegativeCache?: boolean
  /** Explicit publish target to measure upstreamStatus against when tracking differs or is unset. */
  pushTarget?: GitPushTarget
  /** Hide real symlinks at Orca-shared paths; directory-only ignore rules cannot hide those links. */
  sharedLinkPaths?: readonly string[]
}
