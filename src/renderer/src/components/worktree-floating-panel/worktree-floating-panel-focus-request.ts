const FOCUS_REQUEST_TTL_MS = 2000

const focusRequestExpiryByWorktreeId = new Map<string, number>()

/** Asks the workspace's panel to take focus when it next shows, including the first mount
 *  after a toggle creates its group. */
export function requestWorktreeFloatingPanelFocus(worktreeId: string): void {
  focusRequestExpiryByWorktreeId.set(worktreeId, Date.now() + FOCUS_REQUEST_TTL_MS)
}

export function consumeWorktreeFloatingPanelFocusRequest(worktreeId: string): boolean {
  const expiresAt = focusRequestExpiryByWorktreeId.get(worktreeId)
  focusRequestExpiryByWorktreeId.delete(worktreeId)
  return expiresAt !== undefined && expiresAt >= Date.now()
}
