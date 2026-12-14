import type { AppState } from '../../../types'
import type { EditorSlice } from '../types/editor-slice'
import type { EditorOpenTargetOptions, OpenFile } from '../types/open-file'
import type { DiffSource } from '../../../../../../shared/editor/views/editor-tab-view-types'
import { toSshExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { areLocalWindowsWslPathAliases } from '../../../../../../shared/file-access/wsl-path-aliases'
import { normalizeRuntimePathSeparators } from '../../../../../../shared/file-access/cross-platform-path'
import { getConnectionIdForFileFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import { isLocalWindowsDesktopClient } from '@/app-shell/chrome/desktop-window-chrome'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { diffEditorFileId } from '../../../../../../shared/workspace-session/workspace-session-pane-ownership'

export function runtimeOwnerKey(runtimeEnvironmentId: string | null | undefined): string | null {
  return runtimeEnvironmentId?.trim() || null
}

export function isSameEditorOwner(
  file: Pick<OpenFile, 'worktreeId' | 'runtimeEnvironmentId'>,
  worktreeId: string,
  runtimeEnvironmentId: string | null | undefined
): boolean {
  return (
    file.worktreeId === worktreeId &&
    runtimeOwnerKey(file.runtimeEnvironmentId) === runtimeOwnerKey(runtimeEnvironmentId)
  )
}

export function mayShareEditorBackingFile(candidate: OpenFile, file: OpenFile): boolean {
  if (
    candidate.filePath !== file.filePath ||
    runtimeOwnerKey(candidate.runtimeEnvironmentId) !== runtimeOwnerKey(file.runtimeEnvironmentId)
  ) {
    return false
  }
  const candidateHost =
    candidate.operationProvenance?.generation.route.executionHostId ??
    (candidate.externalSshTargetId
      ? toSshExecutionHostId(candidate.externalSshTargetId)
      : undefined)
  const fileHost =
    file.operationProvenance?.generation.route.executionHostId ??
    (file.externalSshTargetId ? toSshExecutionHostId(file.externalSshTargetId) : undefined)
  // Missing provenance cannot prove that a retained view uses a different backing file.
  return !candidateHost || !fileHost || candidateHost === fileHost
}

/** Slashes and drive letter only: a case-sensitive folder can hold `App.ts` and `app.ts`, and NTFS keeps NFC and NFD names apart. */
function windowsSeparatorKey(path: string): string {
  const key = normalizeRuntimePathSeparators(path)
  return /^[A-Za-z]:\//.test(key) ? key[0].toLowerCase() + key.slice(1) : key
}

/** Windows spells one local file several ways: `C:\a` (folder pickers), `C:/a` (terminal links) and WSL UNC aliases. */
export function canReuseLocalWslAlias(
  state: AppState,
  existing: OpenFile,
  file: Pick<OpenFile, 'filePath' | 'worktreeId' | 'runtimeEnvironmentId' | 'externalSshTargetId'>,
  runtimeEnvironmentId: string | null | undefined
): boolean {
  return (
    isLocalWindowsDesktopClient() &&
    runtimeOwnerKey(runtimeEnvironmentId) === null &&
    !existing.externalSshTargetId?.trim() &&
    !file.externalSshTargetId?.trim() &&
    (areLocalWindowsWslPathAliases(existing.filePath, file.filePath) ||
      windowsSeparatorKey(existing.filePath) === windowsSeparatorKey(file.filePath)) &&
    getConnectionIdForFileFromState(state, file.worktreeId, file.filePath) === null &&
    getConnectionIdForFileFromState(state, existing.worktreeId, existing.filePath) === null
  )
}

export function buildOwnedEditorFileId(
  filePath: string,
  worktreeId: string,
  runtimeEnvironmentId: string | null | undefined
): string {
  const runtimeKey = runtimeOwnerKey(runtimeEnvironmentId) ?? 'local'
  return `editor:${encodeURIComponent(worktreeId)}:${encodeURIComponent(runtimeKey)}:${encodeURIComponent(filePath)}`
}

export function buildDiffEditorFileId(
  worktreeId: string,
  diffSource: DiffSource,
  relativePath: string,
  runtimeEnvironmentId: string | null | undefined
): string {
  return diffEditorFileId(worktreeId, diffSource, relativePath, runtimeEnvironmentId)
}

export function withDiffContentReloadRequest(file: OpenFile): OpenFile {
  return {
    ...file,
    diffContentReloadNonce: (file.diffContentReloadNonce ?? 0) + 1
  }
}

export function shouldRequestExistingFileContentReload(
  existing: OpenFile,
  nextMode: OpenFile['mode'],
  options: EditorOpenTargetOptions | undefined
): boolean {
  return (
    options?.forceContentReload === true &&
    !existing.isDirty &&
    (existing.mode === 'edit' || existing.mode === 'markdown-preview') &&
    (nextMode === 'edit' || nextMode === 'markdown-preview')
  )
}

export function isEditorFileIdOccupiedByOtherOwner(
  file: Pick<
    OpenFile,
    'id' | 'worktreeId' | 'runtimeEnvironmentId' | 'markdownPreviewSourceFileId'
  >,
  filePath: string,
  worktreeId: string,
  runtimeEnvironmentId: string | null | undefined
): boolean {
  if (isSameEditorOwner(file, worktreeId, runtimeEnvironmentId)) {
    return false
  }
  return file.id === filePath || file.markdownPreviewSourceFileId === filePath
}

export function matchesEditorMode(
  file: OpenFile,
  modes: readonly OpenFile['mode'][] | undefined
): boolean {
  return !modes || modes.includes(file.mode)
}

export function getReusableOpenFileModes(mode: OpenFile['mode']): readonly OpenFile['mode'][] {
  // Why: one path can be open as both a diff and an editable tab; matching by path alone would collapse them onto one OpenFile.
  return [mode]
}

export function resolveEditorFileIdForOwner(
  state: Pick<EditorSlice, 'openFiles'>,
  filePath: string,
  worktreeId: string,
  runtimeEnvironmentId: string | null | undefined,
  modes?: readonly OpenFile['mode'][]
): string {
  const existing = state.openFiles.find(
    (file) =>
      file.filePath === filePath &&
      matchesEditorMode(file, modes) &&
      isSameEditorOwner(file, worktreeId, runtimeEnvironmentId)
  )
  if (existing) {
    return existing.id
  }
  // Why: restore always names a server's file by its owned id; minting it on first open avoids a rename (and remount) at restart.
  if (runtimeOwnerKey(runtimeEnvironmentId) !== null) {
    return buildOwnedEditorFileId(filePath, worktreeId, runtimeEnvironmentId)
  }
  // Why: every frame restores floating files under their owned id; minting it here keeps main's tab on the same id.
  if (worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
    return buildOwnedEditorFileId(filePath, worktreeId, runtimeEnvironmentId)
  }
  // Why: preview-only markdown tabs reserve their source id too; treat it like an open editor id so same-path owners don't collapse.
  return state.openFiles.some((file) =>
    isEditorFileIdOccupiedByOtherOwner(file, filePath, worktreeId, runtimeEnvironmentId)
  )
    ? buildOwnedEditorFileId(filePath, worktreeId, runtimeEnvironmentId)
    : filePath
}
