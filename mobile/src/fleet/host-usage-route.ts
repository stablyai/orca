/** The Fleet route's `view` that shows one paired computer's Resources; it needs no Fleet. */
export const HOST_USAGE_VIEW_PARAM = 'workspaces'

/** The workspace that Resources page marks, as its sheet opened it. */
export const HOST_USAGE_WORKSPACE_PARAM = 'workspace'

export function hostUsagePath(hostId: string, worktreeId?: string): string {
  const workspace = worktreeId
    ? `&${HOST_USAGE_WORKSPACE_PARAM}=${encodeURIComponent(worktreeId)}`
    : ''
  return `/h/${encodeURIComponent(hostId)}/fleet?view=${HOST_USAGE_VIEW_PARAM}${workspace}`
}
