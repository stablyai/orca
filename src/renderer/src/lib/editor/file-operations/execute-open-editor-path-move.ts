import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'
import type { DiffCommentOwner } from '@/store/slices/diff-comments/diff-comment-owner'
import {
  getRuntimeTargetHostId,
  runtimeTargetEnvironmentId
} from '@/runtime/rpc/targets/runtime-client-target'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { renameRuntimePath } from '@/runtime/files/mutations/runtime-file-mutation-client'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { notifyFileExplorerPathMove } from '@/lib/files/explorer/file-explorer-path-moves'
import { requestEditorSaveQuiesce } from '@/lib/editor/autosave/editor-autosave'
import {
  endMoveInOtherWindows,
  holdMoveInOtherWindows,
  holdMovedPath,
  openFilesOnMove,
  verifyMovedFiles,
  type EditorPathMove
} from '@/lib/editor/file-operations/editor-path-move-in-other-windows'
import {
  followsWorkingFileMove,
  remapOpenEditorTabsForPathChange
} from '@/lib/editor/file-operations/remap-open-editor-tabs-for-path-change'
import {
  isRuntimePathAbsolute,
  isWindowsAbsolutePathLike,
  rebasePathInsideRoot,
  relativePathInsideRoot,
  resolveRuntimePath
} from '#shared/file-access/cross-platform-path'
import { lazyWorktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import { createNonSecureContextUuid as createBrowserUuid } from '#shared/identifiers/non-secure-context-uuid'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { verifyLatchedMoveDestinations } from '@/hooks/useEditorExternalWatch'
import { notifyHostOfMirroredEditorClose } from '@/runtime/web-session-tabs-sync/closing/close-mirrored-editor-tab'
import { editorMoveOwnerFromContext } from '@/lib/editor/file-operations/open-editor-move-owner'
import { documentFolderAccess } from '@/lib/files/access/local-file-access'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { isRemoteClientLayoutWorkspace } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import { contentRekeyOutcome } from '@/runtime/workspace-layout/intents/layout-owner-content-rekeys'
import { translate } from '@/i18n/i18n'
import type {
  EditorFilePlacement,
  RekeyOpenFilesResult
} from '@/store/slices/editor/types/open-file-path-rekey'

type RekeyFailureReason = Extract<RekeyOpenFilesResult, { ok: false }>['reason']

function formatRekeyFailureReason(reason: RekeyFailureReason): string {
  switch (reason) {
    case 'collision':
      return translate('auto.lib.editor.fileOperations.retargetReasonCollision', 'collision')
    case 'stale':
      return translate('auto.lib.editor.fileOperations.retargetReasonStale', 'stale')
  }
}

/** Use the route that moved the file, even if another copy is selected by the time it finishes. */
function movedNoteOwner(
  worktreeId: string,
  { target, expectedExecutionHostId: at }: RuntimeFileOperationArgs
): DiffCommentOwner | null {
  if (!at) {
    return null
  }
  if (parseWorkspaceKey(worktreeId)?.type === 'folder') {
    return {
      kind: 'folder',
      worktreeId,
      executionHostId: target.kind === 'environment' ? getRuntimeTargetHostId(target) : at,
      runtimeEnvironmentId: runtimeTargetEnvironmentId(target)
    }
  }
  const endpoint = target.kind === 'environment' ? target : { kind: 'self' as const }
  return { kind: 'worktree', worktreeId, authority: { endpoint, at } }
}

function retargetFailedMessage(reason: RekeyFailureReason): string {
  return translate(
    'auto.lib.editor.fileOperations.retargetOpenEditorsFailed',
    'Could not retarget open editors for the move ({{reason}}).',
    { reason: formatRekeyFailureReason(reason) }
  )
}

/** Quiesce saves, suppress source events, rename disk, rekey sessions atomically and verify destination echoes. Failed rename leaves store state untouched and releases suppression. */
export async function executeOpenEditorPathMove(args: {
  context: RuntimeFileOperationArgs
  fromPath: string
  toPath: string
  worktreeId: string
  worktreePath: string
  /** The moved file is a user-named document: main allows any destination, and the move back. */
  documentScoped?: boolean
}): Promise<void> {
  const { context, fromPath, toPath, worktreeId, worktreePath } = args
  // Unique across windows and reloads: other windows keep their hold under this id.
  const operationId = createBrowserUuid()

  // Scope by host: identical absolute paths on other SSH/runtime/local hosts name untouched files.
  const owner = editorMoveOwnerFromContext(context, worktreeId)
  const move: EditorPathMove = {
    operationId,
    fromPath,
    toPath,
    worktreeId,
    worktreePath,
    owner,
    connectionId: context.connectionId
  }
  const affected = openFilesOnMove(move, fromPath)
  const releaseMovedPath = holdMovedPath(move, affected)
  const heldInOtherWindows = holdMoveInOtherWindows(move)
  let renamedInOtherWindows: EditorFilePlacement[]
  let moved = false

  try {
    // Wait for autosaves so a trailing write cannot recreate the old path after rename.
    const [held] = await Promise.all([
      heldInOtherWindows,
      ...affected.map((f) => requestEditorSaveQuiesce({ fileId: f.id }))
    ])
    // Going on would rename that window's tab without the text only it holds.
    if (!held) {
      throw new Error(retargetFailedMessage('stale'))
    }
    renamedInOtherWindows = held
    await renameRuntimePath(
      context,
      fromPath,
      toPath,
      args.documentScoped ? documentFolderAccess(fromPath) : undefined
    )
    notifyFileExplorerPathMove({ worktreeId, fromPath, toPath })
  } catch (err) {
    releaseMovedPath()
    endMoveInOtherWindows(move, false)
    throw err
  }

  // Release source suppression only after rollback, including on errors, so late forward-rename events stay suppressed.
  try {
    // Capture host-close IDs before rekey changes them, but send only after commit.
    const mirrorState = useAppStore.getState()
    const mirroredAffected = affected.filter((f) => {
      if (!f.mirroredFromRuntimeSession || !followsWorkingFileMove(f)) {
        return false
      }
      const envId = runtimeEnvironmentIdUnlessTwin(mirrorState, f.worktreeId)
      // Why: with a layout route the rename keeps the server's tab id, so a close would hit the renamed tab.
      return !envId || !isRemoteClientLayoutWorkspace(envId, f.worktreeId)
    })

    let rekeyResult = remapOpenEditorTabsForPathChange({
      fromPath,
      toPath,
      worktreePath,
      worktreeId,
      owner,
      moveOperationId: operationId,
      renamedInOtherWindows
    })
    if (rekeyResult.ok && !(await contentRekeyOutcome(affected.map((file) => file.id)))) {
      rekeyResult = { ok: false, reason: 'stale' }
    }
    if (!rekeyResult.ok) {
      // Undo disk rename if editor rekey fails, or the open source session would point to a vanished path.
      let rollbackError: unknown
      try {
        await renameRuntimePath(
          context,
          toPath,
          fromPath,
          args.documentScoped ? documentFolderAccess(toPath) : undefined
        )
        notifyFileExplorerPathMove({ worktreeId, fromPath: toPath, toPath: fromPath })
      } catch (err) {
        rollbackError = err
      }
      const base = retargetFailedMessage(rekeyResult.reason)
      throw new Error(
        rollbackError
          ? translate(
              'auto.lib.editor.fileOperations.retargetOpenEditorsRollbackFailed',
              '{{base}} The on-disk move could not be undone and the file may remain at the new path: {{error}}',
              {
                base,
                error: errorMessage(rollbackError)
              }
            )
          : base
      )
    }

    // Close old mirrored host tabs after local rekey; close intent prevents snapshots resurrecting the old path.
    for (const file of mirroredAffected) {
      // The pin names a path that is gone; an unsaved draft on the host still refuses.
      notifyHostOfMirroredEditorClose(mirrorState, file.worktreeId, file.id, undefined, {
        pinConfirmed: true
      })
    }
    moved = true
  } finally {
    releaseMovedPath()
    endMoveInOtherWindows(move, moved)
  }

  verifyMovedFiles(move, verifyLatchedMoveDestinations)

  const noteOwner = movedNoteOwner(worktreeId, context)
  if (!noteOwner) {
    return
  }
  const flavor = isWindowsAbsolutePathLike(worktreePath) ? 'windows' : 'posix'
  const folds = lazyWorktreeHostFoldsUnicodeSpellings(worktreeId)
  appStoreActions.moveMarkdownReviewNotes(noteOwner, (path) => {
    const absolute = isRuntimePathAbsolute(path, flavor)
    const file = absolute ? path : resolveRuntimePath(worktreePath, path, flavor)
    // rebasePathInsideRoot folds accents. Linux can have both spellings in one folder.
    const moved =
      flavor === 'windows' || folds()
        ? rebasePathInsideRoot(file, fromPath, toPath)
        : file === fromPath || file.startsWith(`${fromPath}/`)
          ? toPath + file.slice(fromPath.length)
          : null
    return moved && !absolute ? relativePathInsideRoot(worktreePath, moved) : moved
  })
}
