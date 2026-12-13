// Editor tab ids and file owners between a server's frames and a paired desktop's: the desktop names
// a server file by the server's environment; the server owns its files with no environment.

import type { LayoutEditorView } from '../../../../../shared/workspace-layout/editor-tabs/layout-editor-view'
import type {
  PublishedEditorFile,
  PublishedWorkspaceLayout
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { ownedEditorFileId } from '../../../../../shared/workspace-session/workspace-session-pane-ownership'

/** A server editor tab names its file by path or by owned id; the desktop always uses the owned id. */
export function desktopEditorEntityId(
  entityId: string,
  layout: PublishedWorkspaceLayout,
  environmentId: string
): string {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return entityId
  }
  const filePath =
    layout.editorFiles.find(
      (candidate) =>
        ownedEditorFileId(candidate.filePath, layout.worktreeId, candidate.runtimeEnvironmentId) ===
        entityId
    )?.filePath ??
    // Why only the path: every desktop record of a server file is owned by that server, whichever server record a bare path names.
    (layout.editorFiles.some((candidate) => candidate.filePath === entityId) ? entityId : null)
  return filePath === null
    ? entityId
    : ownedEditorFileId(filePath, layout.worktreeId, environmentId)
}

/** A desktop editor view's file as its server knows it: owned by no environment. */
export function serverEditorViewFile(file: LayoutEditorView['file']): LayoutEditorView['file'] {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return file
  }
  const { runtimeEnvironmentId: _desktopOwner, ...serverFile } = file
  return serverFile
}

export function desktopEditorFile(
  file: PublishedEditorFile,
  environmentId: string
): PublishedEditorFile {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return file
  }
  // The server's SSH target names a host of the server's, never one of this desktop's.
  const { externalSshTargetId: _serverTarget, ...rest } = file
  return { ...rest, runtimeEnvironmentId: environmentId }
}

export function desktopEditorViewFile(
  file: LayoutEditorView['file'],
  environmentId: string
): LayoutEditorView['file'] {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return file
  }
  const { externalSshTargetId: _serverTarget, ...rest } = file
  return { ...rest, runtimeEnvironmentId: environmentId }
}

/** A desktop editor file id as the server knows it: its own file, owned by no environment; unchanged
 *  when no record names it (`desktopEditorEntityId` then hands it back unchanged too). */
export function serverEditorFileId(
  fileId: string,
  worktreeId: string,
  files: readonly Pick<PublishedEditorFile, 'filePath' | 'runtimeEnvironmentId'>[]
): string {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return fileId
  }
  const file = files.find(
    (candidate) =>
      ownedEditorFileId(candidate.filePath, worktreeId, candidate.runtimeEnvironmentId) === fileId
  )
  return file ? ownedEditorFileId(file.filePath, worktreeId, undefined) : fileId
}

export function serverEditorEntityId(entityId: string, layout: PublishedWorkspaceLayout): string {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return entityId
  }
  return serverEditorFileId(entityId, layout.worktreeId, layout.editorFiles)
}
