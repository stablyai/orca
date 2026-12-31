import type { Worktree } from './workspace-list-types'

/** When a workspace last changed, from the freshest stamp the host sent. */
export function workspaceActivityAt(row: Worktree): number | null {
  // Hosts send 0 for a folder workspace's missing activity stamp; keep looking for a real stamp.
  for (const at of [row.lastActivityAt, row.lastOutputAt, row.createdAt]) {
    if (typeof at === 'number' && at > 0) {
      return at
    }
  }
  return null
}
