import type { AppState } from '../../../types'
import type { EditorSlice } from '../types/editor-slice'
import type { EditorOpenTargetOptions, OpenFile } from '../types/open-file'
import type { DiffSource } from '#shared/editor/views/editor-tab-view-types'
import {
  canonicalExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { isWindowsAbsolutePathLike } from '#shared/file-access/cross-platform-path'
import { editorBufferPathKey } from '../buffers/editor-buffer-identity'
import { isLocalWindowsDesktopClient } from '@/app-shell/chrome/desktop-window-chrome'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { markdownPreviewFileId } from '#shared/workspace-layout/editor-tabs/markdown-preview-file-id'
import {
  diffEditorFileId,
  ownedEditorFileId
} from '#shared/workspace-session/workspace-session-pane-ownership'
import {
  canReuseLocalWslAlias,
  canReuseWindowsPathSpellingAlias,
  executionHostKey,
  executionHostMatches,
  matchesWindowsPathSpelling,
  resolveExistingEditorExecutionHost
} from './windows-editor-path-aliases'

export { canReuseLocalWslAlias, canReuseWindowsPathSpellingAlias }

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
    runtimeOwnerKey(candidate.runtimeEnvironmentId) !== runtimeOwnerKey(file.runtimeEnvironmentId)
  ) {
    return false
  }
  const sameExactPath = candidate.filePath === file.filePath
  if (
    !sameExactPath &&
    (!isWindowsAbsolutePathLike(candidate.filePath) || !isWindowsAbsolutePathLike(file.filePath))
  ) {
    return false
  }
  const candidateHost = executionHostKey(candidate)
  const fileHost = executionHostKey(file)
  // Missing provenance cannot prove that a retained view uses a different backing file.
  if (candidateHost && fileHost && candidateHost !== fileHost) {
    return false
  }
  if (sameExactPath) {
    return true
  }
  return matchesWindowsPathSpelling(
    candidate.filePath,
    file.filePath,
    () =>
      isLocalWindowsDesktopClient() &&
      runtimeOwnerKey(candidate.runtimeEnvironmentId) === null &&
      !candidate.externalSshTargetId?.trim() &&
      !file.externalSshTargetId?.trim() &&
      (!candidateHost || candidateHost === LOCAL_EXECUTION_HOST_ID) &&
      (!fileHost || fileHost === LOCAL_EXECUTION_HOST_ID)
  )
}

export function findReusableEditorFile(
  state: AppState,
  file: Pick<
    OpenFile,
    | 'filePath'
    | 'worktreeId'
    | 'runtimeEnvironmentId'
    | 'externalSshTargetId'
    | 'executionHostId'
    | 'terminalArtifactGrantId'
    | 'operationProvenance'
  >,
  runtimeEnvironmentId: string | null | undefined,
  modes?: readonly OpenFile['mode'][],
  options?: {
    executionHostId?: string
    alias?: OpenFile
    onAliasInState?: (open: OpenFile) => void
  }
): OpenFile | undefined {
  const fileWindowsKey = isWindowsAbsolutePathLike(file.filePath)
    ? editorBufferPathKey(file.filePath, true)
    : undefined
  const requestedExecutionHost = executionHostKey(file, options?.executionHostId)
  let pathSpellingMatch: OpenFile | undefined
  const exact = state.openFiles.find((open) => {
    if (
      !matchesEditorMode(open, modes) ||
      !isSameEditorOwner(open, file.worktreeId, runtimeEnvironmentId) ||
      !executionHostMatches(resolveExistingEditorExecutionHost(state, open), requestedExecutionHost)
    ) {
      return false
    }
    if (
      options?.alias &&
      open.id === options.alias.id &&
      open.filePath === options.alias.filePath
    ) {
      options.onAliasInState?.(open)
    }
    if (open.filePath === file.filePath) {
      return true
    }
    if (
      !pathSpellingMatch &&
      (canReuseLocalWslAlias(state, open, file, runtimeEnvironmentId, options?.executionHostId) ||
        (fileWindowsKey !== undefined &&
          canReuseWindowsPathSpellingAlias(
            state,
            open,
            file,
            runtimeEnvironmentId,
            options?.executionHostId,
            fileWindowsKey
          )))
    ) {
      pathSpellingMatch = open
    }
    return false
  })
  return exact ?? pathSpellingMatch
}

export function buildOwnedEditorFileId(
  filePath: string,
  worktreeId: string,
  runtimeEnvironmentId: string | null | undefined,
  executionHostId?: string
): string {
  return ownedEditorFileId(filePath, worktreeId, runtimeEnvironmentId, executionHostId)
}

/** A submodule's own staged edit and its parent's staged pointer are separate diffs of one path. */
export function diffIdentitySource<Source extends DiffSource | undefined>(
  diffSource: Source,
  stagedInSubmodule: boolean | undefined
): Source | 'submodule-index' {
  return diffSource === 'staged' && stagedInSubmodule ? 'submodule-index' : diffSource
}

export function buildDiffEditorFileId(
  worktreeId: string,
  diffSource: DiffSource,
  relativePath: string,
  runtimeEnvironmentId: string | null | undefined,
  stagedInSubmodule?: boolean
): string {
  return diffEditorFileId(
    worktreeId,
    diffIdentitySource(diffSource, stagedInSubmodule),
    relativePath,
    runtimeEnvironmentId
  )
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
    | 'id'
    | 'worktreeId'
    | 'runtimeEnvironmentId'
    | 'markdownPreviewSourceFileId'
    | 'externalSshTargetId'
    | 'executionHostId'
    | 'operationProvenance'
  > & { mode?: OpenFile['mode'] },
  filePath: string,
  worktreeId: string,
  runtimeEnvironmentId: string | null | undefined,
  executionHostId?: string
): boolean {
  if (
    isSameEditorOwner(file, worktreeId, runtimeEnvironmentId) &&
    executionHostMatches(executionHostKey(file), executionHostId)
  ) {
    return false
  }
  return (
    file.id === filePath ||
    file.markdownPreviewSourceFileId === filePath ||
    file.id === `markdown-preview::${filePath}`
  )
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

export function resolveMarkdownPreviewTarget(
  state: AppState,
  file: Pick<
    OpenFile,
    | 'filePath'
    | 'relativePath'
    | 'worktreeId'
    | 'runtimeEnvironmentId'
    | 'externalSshTargetId'
    | 'executionHostId'
    | 'terminalArtifactGrantId'
    | 'operationProvenance'
    | 'readOnly'
  >,
  runtimeEnvironmentId: string | null | undefined,
  explicitSourceFileId?: string,
  executionHostId?: ExecutionHostId
): { id: string; sourceFileId: string } {
  const explicitSource =
    explicitSourceFileId !== undefined
      ? state.openFiles.find((open) => open.id === explicitSourceFileId)
      : undefined
  const fileWithSourceAuthority = explicitSource
    ? {
        ...file,
        externalSshTargetId: file.externalSshTargetId ?? explicitSource.externalSshTargetId,
        executionHostId: file.executionHostId ?? explicitSource.executionHostId,
        terminalArtifactGrantId:
          file.terminalArtifactGrantId ?? explicitSource.terminalArtifactGrantId,
        operationProvenance: file.operationProvenance ?? explicitSource.operationProvenance
      }
    : file
  const resolvedExecutionHostId = executionHostKey(fileWithSourceAuthority, executionHostId)
  const previewHostId = parseExecutionHostId(resolvedExecutionHostId)?.id
  const existingPreview =
    (explicitSourceFileId !== undefined
      ? state.openFiles.find(
          (open) =>
            open.mode === 'markdown-preview' &&
            isSameEditorOwner(open, file.worktreeId, runtimeEnvironmentId) &&
            executionHostMatches(
              resolveExistingEditorExecutionHost(state, open),
              resolvedExecutionHostId
            ) &&
            (open.markdownPreviewSourceFileId === explicitSourceFileId ||
              open.id === `markdown-preview::${explicitSourceFileId}`)
        )
      : undefined) ??
    findReusableEditorFile(
      state,
      fileWithSourceAuthority,
      runtimeEnvironmentId,
      ['markdown-preview'],
      { executionHostId: resolvedExecutionHostId }
    )
  const fileWithPreviewAuthority =
    existingPreview && explicitSourceFileId === undefined
      ? {
          ...file,
          externalSshTargetId: file.externalSshTargetId ?? existingPreview.externalSshTargetId,
          executionHostId: file.executionHostId ?? existingPreview.executionHostId,
          terminalArtifactGrantId:
            file.terminalArtifactGrantId ?? existingPreview.terminalArtifactGrantId,
          operationProvenance: file.operationProvenance ?? existingPreview.operationProvenance
        }
      : fileWithSourceAuthority
  const sourceExecutionHostId = executionHostKey(fileWithPreviewAuthority, executionHostId)
  const liveEditId =
    explicitSourceFileId ??
    findReusableEditorFile(state, fileWithPreviewAuthority, runtimeEnvironmentId, ['edit'], {
      executionHostId: sourceExecutionHostId
    })?.id
  const sourceFileId =
    liveEditId ??
    existingPreview?.markdownPreviewSourceFileId ??
    resolveEditorFileIdForOwner(
      state,
      file.filePath,
      file.worktreeId,
      runtimeEnvironmentId,
      ['edit'],
      sourceExecutionHostId
    )
  return {
    id:
      existingPreview?.id ??
      markdownPreviewFileId({
        ...fileWithSourceAuthority,
        executionHostId: previewHostId,
        readOnly: file.readOnly ?? explicitSource?.readOnly,
        runtimeEnvironmentId
      }),
    sourceFileId
  }
}

export function resolveEditorFileIdForOwner(
  state: Pick<EditorSlice, 'openFiles'>,
  filePath: string,
  worktreeId: string,
  runtimeEnvironmentId: string | null | undefined,
  modes?: readonly OpenFile['mode'][],
  executionHostId?: string
): string {
  const normalizedHostId = executionHostId
    ? (canonicalExecutionHostId(executionHostId) ?? executionHostId)
    : undefined
  const existing = state.openFiles.find(
    (file) =>
      file.filePath === filePath &&
      matchesEditorMode(file, modes) &&
      isSameEditorOwner(file, worktreeId, runtimeEnvironmentId) &&
      executionHostMatches(executionHostKey(file), normalizedHostId)
  )
  if (existing) {
    return existing.id
  }
  // Why: a restored preview names its source before that is open; another id would leave it unlinked.
  const reservedId =
    !modes || modes.includes('edit')
      ? state.openFiles.find(
          (file) =>
            file.mode === 'markdown-preview' &&
            file.filePath === filePath &&
            isSameEditorOwner(file, worktreeId, runtimeEnvironmentId) &&
            executionHostMatches(executionHostKey(file), normalizedHostId)
        )?.markdownPreviewSourceFileId
      : undefined
  if (reservedId && !state.openFiles.some((file) => file.id === reservedId)) {
    return reservedId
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
    isEditorFileIdOccupiedByOtherOwner(
      file,
      filePath,
      worktreeId,
      runtimeEnvironmentId,
      normalizedHostId
    )
  )
    ? buildOwnedEditorFileId(filePath, worktreeId, runtimeEnvironmentId, normalizedHostId)
    : filePath
}
