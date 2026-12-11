/** A run recorded under a worktree id that has since been re-keyed (e.g. `C:\…` to `C:/…`, #57602)
 *  still names the row that lists the old id among its prior ids. */
export function isAutomationRunWorkspace(
  row: { id: string; priorWorktreeIds?: readonly string[] },
  workspaceId: string | null | undefined
): boolean {
  return !!workspaceId && (row.id === workspaceId || !!row.priorWorktreeIds?.includes(workspaceId))
}
