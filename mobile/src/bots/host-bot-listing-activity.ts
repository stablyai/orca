import type { Worktree } from '../worktree/workspace-list/workspace-list-types'

export const hostBotListingActivityAt = (rows: readonly Worktree[]): number =>
  Math.max(0, ...rows.map((row) => row.lastActivityAt ?? 0).filter(Number.isFinite))
