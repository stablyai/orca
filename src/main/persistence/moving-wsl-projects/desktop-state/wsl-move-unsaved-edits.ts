/** Every unsaved text of a moved project, as records of its files on the host. */
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { errorMessage } from '../../../../shared/errors/error-message'
import { editorTabShowsFile } from '../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import type { WslMoveCutover } from '../../../../shared/wsl-move/wsl-move-cutover'
import {
  foldRepeatedEditorFiles,
  holdsUnsavedText,
  unsavedDraftFiles
} from '../../../../shared/workspace-session/repeated-editor-files'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '../../../../shared/workspace-session/workspace-session-state-types'
import type { RemoteServerDesktopOverlayStore } from '../../../runtime/workspace-layout/remote-server-desktop-overlay-store'
import type { Store } from '../../loading-store/store'
import { isHostBoundOpenFile } from '../../migrating-orcad-catalog/source/worktrees/orcad-source-draft-rename'
import { scanWslMoveCutovers } from '../cutover-recovery/wsl-move-cutover-journal'
import { wslMoveDesktopRewriteContext } from './wsl-move-rewrite-step'
import { WSL_MOVE_HOST_SESSION_SEED_STORE_ID } from './wsl-move-desktop-rewrite-stores'
import { wslMoveRewriteScope, type WslMoveRewriteScope } from './wsl-move-rewrite-scope'

type UnsavedEditScope = Pick<
  WslMoveRewriteScope,
  'inScope' | 'isShownWorktree' | 'worktreeId' | 'path'
> & {
  /** The environment the moved files open under on this desktop: their editor ids name it. */
  destinationEnvironmentId: string
  /** Texts to leave out, by the workspace key they are saved under. */
  leavesOut?: (owner: string, text: PersistedOpenFile) => boolean
}

/**
 * By host workspace id, one record per file; its further texts are stranded on it. `withSavedFiles`:
 * also the listed files without unsaved text, which tells a saved file from one not listed.
 */
export function wslMoveUnsavedEdits(
  local: Pick<WorkspaceSessionState, 'openFilesByWorktree' | 'activeFileIdByWorktree'>,
  scope: UnsavedEditScope,
  withSavedFiles = false
): Record<string, PersistedOpenFile[]> {
  const edits: Record<string, PersistedOpenFile[]> = {}
  const isShown = ([owner]: [string, unknown]): number => Number(scope.isShownWorktree(owner))
  const byOwner = Object.entries(local.openFilesByWorktree ?? {})
  for (const [owner, saved] of byOwner.sort((a, b) => isShown(b) - isShown(a))) {
    if (!scope.inScope(owner)) {
      continue
    }
    // The first text of a file keeps its tab, so the one on screen goes first.
    const activeId = local.activeFileIdByWorktree?.[owner]
    const isActive = (file: PersistedOpenFile): number =>
      Number(!!activeId && editorTabShowsFile(activeId, file, owner))
    const files = [...saved].sort((a, b) => isActive(b) - isActive(a))
    const worktreeId = scope.worktreeId(owner)
    const savedFiles = withSavedFiles
      ? files.filter((file) => file.readOnly !== true && !holdsUnsavedText(file))
      : []
    const texts = [...unsavedDraftFiles(files), ...savedFiles]
      .filter((file) => !isHostBoundOpenFile(file) && !scope.leavesOut?.(owner, file))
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

export const isHostSessionSeeded = ({ rewrittenStores }: Pick<WslMoveCutover, 'rewrittenStores'>) =>
  rewrittenStores.includes(WSL_MOVE_HOST_SESSION_SEED_STORE_ID)

function currentUnsavedEdits(
  profile: Pick<Store, 'getWorkspaceSession'>,
  scope: WslMoveRewriteScope,
  { destinationEnvironmentId }: Pick<WslMoveCutover, 'destinationEnvironmentId'>
): Record<string, PersistedOpenFile[]> {
  return wslMoveUnsavedEdits(
    profile.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID),
    { ...scope, destinationEnvironmentId },
    true
  )
}

/**
 * Where a window on the host reads unsaved edits: the host's saved partition is read only once. May
 * run again before a late rewrite; once the host session is seeded the edits are the windows' own.
 */
export function keepWslMoveUnsavedEdits(
  profile: Pick<Store, 'getWorkspaceSession'>,
  overlay: Pick<RemoteServerDesktopOverlayStore, 'stageMovedDrafts'>,
  userDataPath: string,
  cutover: WslMoveCutover
): void {
  if (isHostSessionSeeded(cutover)) {
    return
  }
  const scope = wslMoveRewriteScope(wslMoveDesktopRewriteContext(userDataPath, cutover))
  overlay.stageMovedDrafts(cutover.destinationEnvironmentId, {
    migrationId: cutover.migrationId,
    drafts: currentUnsavedEdits(profile, scope, cutover),
    isMovedWorkspace: scope.inScope
  })
}

/**
 * The kept edits as they are now: people may type on while the commit is out. Null until the host
 * session is seeded, since the windows save until that pass and reload after it, and while the journal
 * cannot be read; `put-back` once it no longer has the move.
 */
export function readKeptWslMoveUnsavedEdits(
  profile: Pick<Store, 'getWorkspaceSession'>,
  userDataPath: string,
  migrationId: string
): Record<string, PersistedOpenFile[]> | null | 'put-back' {
  try {
    const cutover = scanWslMoveCutovers(userDataPath).find(
      (entry) => entry.migrationId === migrationId
    )
    if (!cutover) {
      return 'put-back'
    }
    return isHostSessionSeeded(cutover)
      ? currentUnsavedEdits(
          profile,
          wslMoveRewriteScope(wslMoveDesktopRewriteContext(userDataPath, cutover)),
          cutover
        )
      : null
  } catch (error) {
    console.warn('[wsl-move] Could not read the edits kept for a move:', errorMessage(error))
    return null
  }
}
