/** Every unsaved text of a moved project, as records of its files on the host. */
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { WslMoveCutover } from '../../../../shared/wsl-move/wsl-move-cutover'
import {
  foldRepeatedEditorFiles,
  unsavedDraftFiles
} from '../../../../shared/workspace-session/repeated-editor-files'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '../../../../shared/workspace-session/workspace-session-state-types'
import type { RemoteServerDesktopOverlayStore } from '../../../runtime/workspace-layout/remote-server-desktop-overlay-store'
import type { Store } from '../../loading-store/store'
import { isHostBoundOpenFile } from '../../migrating-orcad-catalog/source/worktrees/orcad-source-draft-rename'
import { wslMoveDesktopRewriteContext } from './wsl-move-desktop-rewrite'
import { wslMoveRewriteScope, type WslMoveRewriteScope } from './wsl-move-rewrite-scope'

type UnsavedEditScope = Pick<WslMoveRewriteScope, 'inScope' | 'worktreeId' | 'path'> & {
  /** The environment the moved files open under on this desktop: their editor ids name it. */
  destinationEnvironmentId: string
}

/** By host workspace id, one record per file; its further texts are stranded on it. */
export function wslMoveUnsavedEdits(
  local: Pick<WorkspaceSessionState, 'openFilesByWorktree'>,
  scope: UnsavedEditScope
): Record<string, PersistedOpenFile[]> {
  const edits: Record<string, PersistedOpenFile[]> = {}
  for (const [owner, files] of Object.entries(local.openFilesByWorktree ?? {})) {
    if (!scope.inScope(owner)) {
      continue
    }
    const worktreeId = scope.worktreeId(owner)
    const texts = unsavedDraftFiles(files)
      .filter((file) => !isHostBoundOpenFile(file))
      .map((file) => ({
        ...file,
        filePath: scope.path(file.filePath),
        worktreeId,
        runtimeEnvironmentId: scope.destinationEnvironmentId
      }))
    if (texts.length > 0) {
      edits[worktreeId] = foldRepeatedEditorFiles([...(edits[worktreeId] ?? []), ...texts])
    }
  }
  return edits
}

/** Where a window on the host reads unsaved edits: the host's saved partition is read only once. */
export function keepWslMoveUnsavedEdits(
  profile: Pick<Store, 'getWorkspaceSession'>,
  overlay: Pick<RemoteServerDesktopOverlayStore, 'stageMovedDrafts'>,
  userDataPath: string,
  cutover: WslMoveCutover
): void {
  const { destinationEnvironmentId, migrationId } = cutover
  const scope = wslMoveRewriteScope(wslMoveDesktopRewriteContext(userDataPath, cutover))
  overlay.stageMovedDrafts(destinationEnvironmentId, {
    migrationId,
    drafts: wslMoveUnsavedEdits(profile.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID), {
      ...scope,
      destinationEnvironmentId
    }),
    isMovedWorkspace: scope.inScope
  })
}
