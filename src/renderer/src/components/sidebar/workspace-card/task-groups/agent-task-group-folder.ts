import { relativePathInsideRoot } from '../../../../../../shared/file-access/cross-platform-path'
import { hasDotPathSegment } from '../../../../../../shared/agent-task-groups/agent-task-group-folder-path'

export type TaskGroupFolderCheck =
  | { kind: 'root' }
  | { kind: 'inside'; folderPath: string; label: string }
  | { kind: 'outside' }

/** A group's folder must sit inside its workspace, so its conversations keep the workspace's tabs and host. */
export function checkTaskGroupFolder(
  workspaceRoot: string | null,
  raw: string
): TaskGroupFolderCheck {
  const folderPath = raw.trim()
  if (!folderPath) {
    return { kind: 'root' }
  }
  if (hasDotPathSegment(folderPath)) {
    return { kind: 'outside' }
  }
  if (!workspaceRoot) {
    // Without a root the folder cannot be shown to sit inside the workspace, so Save stays off.
    return { kind: 'outside' }
  }
  const relative = relativePathInsideRoot(workspaceRoot, folderPath)
  if (relative === null) {
    return { kind: 'outside' }
  }
  return relative === ''
    ? { kind: 'root' }
    : { kind: 'inside', folderPath, label: relative.replaceAll('\\', '/') }
}

/** The folder as written below the workspace root, e.g. `pipeline/stage4`. */
export function taskGroupFolderLabel(workspaceRoot: string | null, folderPath: string): string {
  const check = checkTaskGroupFolder(workspaceRoot, folderPath)
  return check.kind === 'inside' ? check.label : folderPath
}

export function folderBaseName(folderPath: string): string {
  return (
    folderPath
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop() || folderPath
  )
}
