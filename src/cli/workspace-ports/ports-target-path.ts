type PortsWorktreePath = {
  taskFolderRoot?: string | null
  git?: { path: string } | null
}

/** Ports follow the Task Folder root when present, otherwise the anchor checkout. */
export function portsTargetWorktreePath(worktree: PortsWorktreePath): string {
  const path = worktree.taskFolderRoot?.trim() || worktree.git?.path
  if (!path) {
    throw new Error('Worktree has no filesystem path')
  }
  return path
}
