/** Which of a worktree's groups an overlay layer draws: the main layout's, or its floating group's.
 *  No scope draws every group, as the global floating workspace does. */
export type OverlayGroupScope = 'main' | 'floating'

export function tabInOverlayScope(
  groupId: string | undefined,
  floatingGroupId: string | null,
  scope: OverlayGroupScope | undefined
): boolean {
  if (!scope) {
    return true
  }
  const inFloatingGroup = groupId !== undefined && groupId === floatingGroupId
  return inFloatingGroup === (scope === 'floating')
}
