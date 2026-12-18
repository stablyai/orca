type PendingBrowserPlacement = {
  groupId: string
  /** The host has published this page, so the create's group intent has been spent. */
  adopted?: boolean
}

const placementByPendingPage = new Map<string, PendingBrowserPlacement>()
const MAX_PENDING_PLACEMENTS = 128

function pageKey(environmentId: string, worktreeId: string, remotePageId: string): string {
  return `${environmentId}\0${worktreeId}\0${remotePageId}`
}

function worktreePrefix(environmentId: string, worktreeId: string): string {
  return `${environmentId}\0${worktreeId}\0`
}

export function recordWebSessionBrowserPlacement(args: {
  environmentId: string
  worktreeId: string
  remotePageId: string
  groupId: string
}): void {
  const key = pageKey(args.environmentId, args.worktreeId, args.remotePageId)
  const existing = placementByPendingPage.get(key)
  if (!existing && placementByPendingPage.size >= MAX_PENDING_PLACEMENTS) {
    throw new Error('Too many paired browser placements are pending.')
  }
  placementByPendingPage.set(key, {
    groupId: args.groupId,
    // Preserve spent intent; re-recording must not revive it.
    ...(existing?.adopted ? { adopted: true } : {})
  })
}

export function moveWebSessionBrowserPlacement(args: {
  environmentId: string
  worktreeId: string
  fromRemotePageId: string
  toRemotePageId: string
}): void {
  const fromKey = pageKey(args.environmentId, args.worktreeId, args.fromRemotePageId)
  const placement = placementByPendingPage.get(fromKey)
  placementByPendingPage.delete(fromKey)
  if (placement) {
    recordWebSessionBrowserPlacement({
      environmentId: args.environmentId,
      worktreeId: args.worktreeId,
      remotePageId: args.toRemotePageId,
      groupId: placement.groupId
    })
    if (placement.adopted) {
      markWebSessionBrowserPlacementAdopted({
        environmentId: args.environmentId,
        worktreeId: args.worktreeId,
        remotePageId: args.toRemotePageId
      })
    }
  }
}

export function forgetWebSessionBrowserPlacement(args: {
  environmentId: string
  worktreeId: string
  remotePageId: string
}): void {
  placementByPendingPage.delete(pageKey(args.environmentId, args.worktreeId, args.remotePageId))
}

export function takeWebSessionBrowserPlacementGroup(args: {
  environmentId: string
  worktreeId: string
  remotePageId: string
}): string | undefined {
  const key = pageKey(args.environmentId, args.worktreeId, args.remotePageId)
  const placement = placementByPendingPage.get(key)
  placementByPendingPage.delete(key)
  return placement?.groupId
}

// Publication spends group intent; local placement now wins so user moves stick. Retain the entry’s group reservation until its create releases it.
export function markWebSessionBrowserPlacementAdopted(args: {
  environmentId: string
  worktreeId: string
  remotePageId: string
}): void {
  const key = pageKey(args.environmentId, args.worktreeId, args.remotePageId)
  const placement = placementByPendingPage.get(key)
  if (placement && !placement.adopted) {
    placementByPendingPage.set(key, { ...placement, adopted: true })
  }
}

export function peekWebSessionBrowserPlacementGroup(args: {
  environmentId: string
  worktreeId: string
  remotePageId: string
}): string | undefined {
  const placement = placementByPendingPage.get(
    pageKey(args.environmentId, args.worktreeId, args.remotePageId)
  )
  return placement?.adopted ? undefined : placement?.groupId
}

export function isWebSessionBrowserPlacementGroupReserved(args: {
  worktreeId: string
  groupId: string
}): boolean {
  const worktreeMarker = `\0${args.worktreeId}\0`
  for (const [key, placement] of placementByPendingPage) {
    if (key.includes(worktreeMarker) && placement.groupId === args.groupId) {
      return true
    }
  }
  return false
}

export function clearWebSessionBrowserPlacementsForWorktree(
  environmentId: string,
  worktreeId: string
): void {
  const prefix = worktreePrefix(environmentId, worktreeId)
  for (const key of placementByPendingPage.keys()) {
    if (key.startsWith(prefix)) {
      placementByPendingPage.delete(key)
    }
  }
}

export function clearWebSessionBrowserPlacementsForEnvironment(environmentId: string): void {
  const prefix = `${environmentId}\0`
  for (const key of placementByPendingPage.keys()) {
    if (key.startsWith(prefix)) {
      placementByPendingPage.delete(key)
    }
  }
}

export function resetWebSessionBrowserPlacementsForTests(): void {
  placementByPendingPage.clear()
}
