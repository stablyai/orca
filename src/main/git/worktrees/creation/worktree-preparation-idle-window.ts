import { WORKTREE_CREATE_PREPARATION_TTL_MS } from '../worktree-operation-options'

// A checkout that took minutes of disk work to write is worth holding longer than one that took seconds.
const IDLE_WINDOW_BUILD_MULTIPLE = 20
const MAX_IDLE_WINDOW_MS = 30 * 60_000

/** How long a ready checkout stays armed, and how far apart claims may be to keep a replacement building. */
export function preparedCheckoutIdleWindowMs(buildMs: number): number {
  return Math.min(
    MAX_IDLE_WINDOW_MS,
    Math.max(WORKTREE_CREATE_PREPARATION_TTL_MS, buildMs * IDLE_WINDOW_BUILD_MULTIPLE)
  )
}
