import { resolveTerminalWorkspacePath } from '../../../../shared/shell/launch/terminal-startup-cwd'

type FolderWorkspaceLookup = {
  getFolderWorkspace: (folderWorkspaceId: string) => { folderPath: string } | undefined
}

/** From main's own records, so a root cwd passes the agent guard only when it is the workspace itself. */
export function resolveSpawnWorkspaceRoot(
  worktreeId: string | undefined,
  store: FolderWorkspaceLookup | undefined
): string | undefined {
  return (
    resolveTerminalWorkspacePath(
      worktreeId,
      (folderWorkspaceId) => store?.getFolderWorkspace(folderWorkspaceId)?.folderPath
    ) || undefined
  )
}
