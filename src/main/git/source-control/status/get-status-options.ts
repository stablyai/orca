import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import type { GitStatusOrigin } from '../../../../shared/git/status/git-status-origin'

export type GetStatusOptions = GitRuntimeOptions & {
  origin?: GitStatusOrigin
  includeIgnored?: boolean
  includeLineStats?: boolean
  reuseLineStats?: boolean
  /** Omit to hide the branch chip and skip its ranged diff. */
  branchLineTotalMergeBase?: string
  /** Keep this many entries (plus up to as many staged and as many conflicted index rows past them) and mark didHitLimit; defaults to DEFAULT_GIT_STATUS_LIMIT, 0 disables. */
  limit?: number
  bypassEffectiveUpstreamNegativeCache?: boolean
  /** Hide real symlinks at Orca-shared paths; directory-only ignore rules cannot hide those links. */
  sharedLinkPaths?: readonly string[]
}
