export const WORKSPACE_GRID_VIEW_MAX_MEMBERS = 6

/** Adds a workspace to the grid view beside the active workspace, which joins first when it is not a member. */
export function addWorkspaceGridViewMember(
  memberIds: readonly string[],
  workspaceId: string,
  activeWorkspaceId: string | null,
  isKnownWorkspace: (workspaceId: string) => boolean
): readonly string[] {
  if (memberIds.includes(workspaceId)) {
    return memberIds
  }
  // Why only at the limit: a member can look unknown while its host reconnects, so it is dropped
  // only when its slot is needed. Removed workspaces are never shown, so they make room first.
  const kept =
    memberIds.length >= WORKSPACE_GRID_VIEW_MAX_MEMBERS
      ? memberIds.filter(isKnownWorkspace)
      : memberIds
  if (kept.length >= WORKSPACE_GRID_VIEW_MAX_MEMBERS) {
    return memberIds
  }
  // Why: with a single free slot the chosen workspace wins; the user asked for that one.
  if (
    activeWorkspaceId &&
    activeWorkspaceId !== workspaceId &&
    !kept.includes(activeWorkspaceId) &&
    kept.length + 2 <= WORKSPACE_GRID_VIEW_MAX_MEMBERS
  ) {
    return [...kept, activeWorkspaceId, workspaceId]
  }
  return [...kept, workspaceId]
}

/** Removes a workspace; a grid view left with one member is cleared because it would show a single pane. */
export function removeWorkspaceGridViewMember(
  memberIds: readonly string[],
  workspaceId: string
): readonly string[] {
  if (!memberIds.includes(workspaceId)) {
    return memberIds
  }
  const remaining = memberIds.filter((id) => id !== workspaceId)
  return remaining.length < 2 ? [] : remaining
}

/**
 * How a sidebar row relates to the grid view. Ids repeat across hosts (STA-4343) and the workbench
 * mounts one copy per id, so another host's copy of a member takes its cell over instead of
 * removing it. An unknown host on either side counts as the member itself.
 */
export function resolveGridViewRowMembership(
  memberIds: readonly string[],
  memberHostIdById: Readonly<Record<string, string>>,
  workspaceId: string,
  rowHostId: string | undefined
): 'member' | 'other-host-copy' | 'none' {
  if (!memberIds.includes(workspaceId)) {
    return 'none'
  }
  const memberHostId = memberHostIdById[workspaceId]
  return memberHostId && rowHostId && memberHostId !== rowHostId ? 'other-host-copy' : 'member'
}

/** Counts only members that still resolve, so removed workspaces never block adding. */
export function isWorkspaceGridViewFull(
  memberIds: readonly string[],
  isKnownWorkspace: (workspaceId: string) => boolean
): boolean {
  return memberIds.filter(isKnownWorkspace).length >= WORKSPACE_GRID_VIEW_MAX_MEMBERS
}

/** A grid view member on screen while another member holds focus; it must not claim focus itself. */
export function isUnfocusedGridViewMember(
  memberIds: readonly string[],
  activeWorkspaceId: string | null,
  workspaceId: string | undefined
): boolean {
  return (
    workspaceId !== undefined &&
    activeWorkspaceId !== null &&
    workspaceId !== activeWorkspaceId &&
    memberIds.includes(activeWorkspaceId) &&
    memberIds.includes(workspaceId)
  )
}

/** The grid view is on screen while the terminal view shows more than one workspace. */
export function isWorkspaceGridViewShown(
  activeView: string,
  visibleWorkspaceIds: readonly string[]
): boolean {
  return activeView === 'terminal' && visibleWorkspaceIds.length > 1
}

/**
 * The workspaces the workbench shows at once: every mountable grid view member while the active
 * workspace is one of them, otherwise just the active workspace.
 */
export function resolveVisibleWorkspaceIds({
  gridViewMemberIds,
  activeWorkspaceId,
  mountableWorkspaceIds
}: {
  gridViewMemberIds: readonly string[]
  activeWorkspaceId: string | null
  mountableWorkspaceIds: ReadonlySet<string>
}): string[] {
  if (!activeWorkspaceId) {
    return []
  }
  if (!gridViewMemberIds.includes(activeWorkspaceId)) {
    return [activeWorkspaceId]
  }
  const visible = gridViewMemberIds.filter((id) => mountableWorkspaceIds.has(id))
  return visible.length < 2 ? [activeWorkspaceId] : visible
}
