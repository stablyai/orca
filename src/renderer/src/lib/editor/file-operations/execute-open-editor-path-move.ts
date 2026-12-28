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
  beginEditorPathMove,
  settleEditorPathMove
} from '@/lib/editor/file-operations/editor-path-move-inflight'
import {
  followsWorkingFileMove,
  remapOpenEditorTabsForPathChange
} from '@/lib/editor/file-operations/remap-open-editor-tabs-for-path-change'
import {
  isPathInsideOrEqual,
  isRuntimePathAbsolute,
  isWindowsAbsolutePathLike,
  rebasePathInsideRoot,
  relativePathInsideRoot,
  resolveRuntimePath
} from '../../../../../shared/file-access/cross-platform-path'
import { lazyWorktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { verifyLatchedMoveDestinations } from '@/hooks/useEditorExternalWatch'
import { notifyHostOfMirroredEditorClose } from '@/runtime/web-session-tabs-sync/closing/close-mirrored-editor-tab'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import {
  editorMoveOwnerFromContext,
  isOpenFileOnMoveOwner
} from '@/lib/editor/file-operations/open-editor-move-owner'
import { documentFolderAccess } from '@/lib/files/access/local-file-access'
import { contentRekeyOutcome } from '@/runtime/workspace-layout/intents/layout-owner-content-rekeys'
import { translate } from '@/i18n/i18n'
import type { RekeyOpenFilesResult } from '@/store/slices/editor/types/open-file-path-rekey'

let moveOperationCounter = 0

function formatRekeyFailureReason(
  reason: Extract<RekeyOpenFilesResult, { ok: false }>['reason']
): string {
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
  const operationId = `editor-move-${(moveOperationCounter += 1)}`

  // Scope by host: identical absolute paths on other SSH/runtime/local hosts name untouched files.
  const moveState = useAppStore.getState()
  const owner = editorMoveOwnerFromContext(context, worktreeId)
  const affected = moveState.openFiles.filter(
    (f) => isPathInsideOrEqual(fromPath, f.filePath) && isOpenFileOnMoveOwner(moveState, f, owner)
  )

  // Suppress the whole move root per scope, including files opened under a moving directory after planning.
  const ownerSubOps: string[] = []
  const scopes = new Map<string, { worktreeId: string; owner: string | null }>()
  const addScope = (wtId: string, owner: string | null): void => {
    scopes.set(`${wtId}::${owner ?? 'local'}`, { worktreeId: wtId, owner })
  }
  addScope(worktreeId, runtimeEnvironmentIdOrLocalUnlessTwin(moveState, worktreeId))
  for (const f of affected) {
    addScope(f.worktreeId, f.runtimeEnvironmentId?.trim() || null)
  }
  for (const [key, scope] of scopes) {
    const subOperationId = `${operationId}::${key}`
    ownerSubOps.push(subOperationId)
    beginEditorPathMove({
      operationId: subOperationId,
      worktreeId: scope.worktreeId,
      runtimeEnvironmentId: scope.owner,
      sourcePaths: [fromPath]
    })
  }

  try {
    // Wait for autosaves so a trailing write cannot recreate the old path after rename.
    await Promise.all(affected.map((f) => requestEditorSaveQuiesce({ fileId: f.id })))
    await renameRuntimePath(
      context,
      fromPath,
      toPath,
      args.documentScoped ? documentFolderAccess(fromPath) : undefined
    )
    notifyFileExplorerPathMove({ worktreeId, fromPath, toPath })
  } catch (err) {
    for (const subOperationId of ownerSubOps) {
      settleEditorPathMove(subOperationId)
    }
    throw err
  }

  // Release source suppression only after rollback, including on errors, so late forward-rename events stay suppressed.
  try {
    // Capture host-close IDs before rekey changes them, but send only after commit.
    const mirrorState = useAppStore.getState()
    const mirroredAffected = affected.filter(
      (f) => f.mirroredFromRuntimeSession && followsWorkingFileMove(f)
    )

    let rekeyResult = remapOpenEditorTabsForPathChange({
      fromPath,
      toPath,
      worktreePath,
      worktreeId,
      owner,
      moveOperationId: operationId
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
      const base = translate(
        'auto.lib.editor.fileOperations.retargetOpenEditorsFailed',
        'Could not retarget open editors for the move ({{reason}}).',
        { reason: formatRekeyFailureReason(rekeyResult.reason) }
      )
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
      notifyHostOfMirroredEditorClose(mirrorState, file.worktreeId, file.id)
    }
  } finally {
    for (const subOperationId of ownerSubOps) {
      settleEditorPathMove(subOperationId)
    }
  }

  // Verify gated destinations proactively so dropped/coalesced watcher events cannot leave autosave blocked.
  const gatedTabIds = useAppStore
    .getState()
    .openFiles.filter((f) => f.pendingSelfMoveEcho?.operationId === operationId)
    .map((f) => f.id)
  if (gatedTabIds.length > 0) {
    verifyLatchedMoveDestinations(worktreePath, context.connectionId, gatedTabIds)
  }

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
