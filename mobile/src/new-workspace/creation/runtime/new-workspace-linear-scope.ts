/** The Linear workspace scope the host reports for the paired account: an explicit selection
 *  (`all` included) wins over the active workspace, then the first connected workspace. */
export function newWorkspaceLinearWorkspaceId(
  status:
    | {
        selectedWorkspaceId?: string | null
        activeWorkspaceId?: string | null
        workspaces?: readonly { id: string }[]
      }
    | null
    | undefined
): string | null {
  return (
    status?.selectedWorkspaceId ?? status?.activeWorkspaceId ?? status?.workspaces?.[0]?.id ?? null
  )
}
