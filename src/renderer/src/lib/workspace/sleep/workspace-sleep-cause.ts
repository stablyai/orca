/**
 * Whether a workspace's latest sleep was the user's or a project move's pause. A move that ends
 * without committing gives back the focus its pause cleared, but never wakes a workspace the user
 * put to sleep since. Bounded by the workspace count.
 */
const sleptByUser = new Map<string, boolean>()

export function noteWorkspaceSleepStarted(workspaceId: string, byProjectMove: boolean): void {
  sleptByUser.set(workspaceId, !byProjectMove)
}

export function wasLastSleptByUser(workspaceId: string): boolean {
  return sleptByUser.get(workspaceId) === true
}
