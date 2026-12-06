import type { ClosedEditorTabSnapshot } from '../types/open-file'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import {
  diffEditorFileId,
  moveEditorFileId,
  parseDiffEditorFileId
} from '../../../../../../shared/workspace-session/workspace-session-pane-ownership'

export function isLocalClosedEditorTab(
  file: Pick<
    ClosedEditorTabSnapshot,
    'runtimeEnvironmentId' | 'externalSshTargetId' | 'operationProvenance'
  >
): boolean {
  const generation = file.operationProvenance?.generation
  const host = generation?.authority?.at ?? generation?.route.executionHostId
  return (
    !file.runtimeEnvironmentId &&
    !file.externalSshTargetId &&
    !generation?.route.runtimeEnvironmentId &&
    (!host || host === LOCAL_EXECUTION_HOST_ID)
  )
}

export function moveClosedEditorTab(
  file: ClosedEditorTabSnapshot,
  oldWorktreeId: string,
  newWorktreeId: string,
  movedPath: (path: string) => string
): ClosedEditorTabSnapshot {
  const renamed = file.worktreeId === oldWorktreeId ? { ...file, worktreeId: newWorktreeId } : file
  const filePath =
    file.worktreeId === oldWorktreeId && isLocalClosedEditorTab(file)
      ? movedPath(file.filePath)
      : file.filePath
  if (filePath === file.filePath) {
    return renamed
  }
  const relativePath = file.relativePath === file.filePath ? filePath : file.relativePath
  const diff = file.reopenId ? parseDiffEditorFileId(file.reopenId, oldWorktreeId) : null
  const reopenId = diff
    ? diffEditorFileId(newWorktreeId, diff.diffSource, diff.relativePath, file.runtimeEnvironmentId)
    : file.reopenId && moveEditorFileId(file.reopenId, oldWorktreeId, newWorktreeId, movedPath)
  return { ...renamed, filePath, relativePath, reopenId }
}
