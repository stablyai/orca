import type { WorktreeDeepLinkOutcome } from '../../shared/worktree-deep-link-outcome'

/** An orca://worktree link main could not finish: unknown here, or on a paired server. */
export type WorktreeLinkEventApi = {
  onWorktreeLinkOutcome: (callback: (outcome: WorktreeDeepLinkOutcome) => void) => () => void
}
