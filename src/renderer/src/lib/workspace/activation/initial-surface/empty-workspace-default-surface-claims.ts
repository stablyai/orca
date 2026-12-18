import type { GatedEmptyWorkspaceReseedIntent } from './worktree-initial-terminal-seeding'

// Detection/host waits own the first surface so other seeders cannot add a shell beside pending chat. Detection carries the latest activation intent; host launch waits replay nothing.
const pendingIntentByWorkspace = new Map<string, GatedEmptyWorkspaceReseedIntent>()
const launchWaitCountByWorkspace = new Map<string, number>()

// Inventory reads and initial shell writes defer the empty UI, but must not suppress seeding.
const loadingByWorkspace = new Map<string, number>()
const listeners = new Set<() => void>()

export function subscribeWorkspaceSurfaceLoading(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function notifyWorkspaceSurfaceLoading(): void {
  for (const listener of listeners) {
    listener()
  }
}

export function isWorkspaceSurfaceLoading(workspaceKey: string): boolean {
  return loadingByWorkspace.has(workspaceKey) || isEmptyWorkspaceDefaultSurfacePending(workspaceKey)
}

export function trackWorkspaceSurfaceLoad(workspaceKey: string): () => void {
  return hold(loadingByWorkspace, workspaceKey)
}

export function holdEmptyWorkspaceDefaultSurfaceForLaunch(workspaceKey: string): () => void {
  return hold(launchWaitCountByWorkspace, workspaceKey)
}

function hold(counts: Map<string, number>, workspaceKey: string): () => void {
  counts.set(workspaceKey, (counts.get(workspaceKey) ?? 0) + 1)
  notifyWorkspaceSurfaceLoading()
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    const remaining = (counts.get(workspaceKey) ?? 1) - 1
    if (remaining > 0) {
      counts.set(workspaceKey, remaining)
    } else {
      counts.delete(workspaceKey)
      notifyWorkspaceSurfaceLoading()
    }
  }
}

/** Records this activation's intent; false when a wait already pending now carries it instead. */
export function claimEmptyWorkspaceDefaultSurface(
  workspaceKey: string,
  intent: GatedEmptyWorkspaceReseedIntent
): boolean {
  const alreadyPending = pendingIntentByWorkspace.has(workspaceKey)
  pendingIntentByWorkspace.set(workspaceKey, intent)
  notifyWorkspaceSurfaceLoading()
  return !alreadyPending
}

export function releaseEmptyWorkspaceDefaultSurface(
  workspaceKey: string
): GatedEmptyWorkspaceReseedIntent | undefined {
  const intent = pendingIntentByWorkspace.get(workspaceKey)
  pendingIntentByWorkspace.delete(workspaceKey)
  notifyWorkspaceSurfaceLoading()
  return intent
}

export function isEmptyWorkspaceDefaultSurfacePending(workspaceKey: string): boolean {
  return pendingIntentByWorkspace.has(workspaceKey) || launchWaitCountByWorkspace.has(workspaceKey)
}
