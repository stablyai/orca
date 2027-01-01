import type { AppState } from '../../../types'
import type { OpenFile } from '../types/open-file'
import {
  canonicalExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toSshExecutionHostId
} from '#shared/execution-host/execution-host'
import { parseMarkdownPreviewFileId } from '#shared/workspace-layout/editor-tabs/markdown-preview-file-id'
import { parseOwnedEditorFileId } from '#shared/workspace-session/workspace-session-pane-ownership'
import { isWindowsAbsolutePathLike } from '#shared/file-access/cross-platform-path'
import { areLocalWindowsWslPathAliases } from '#shared/file-access/wsl-path-aliases'
import { editorBufferPathKey } from '../buffers/editor-buffer-identity'
import { getConnectionIdForFileFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import { isLocalWindowsDesktopClient } from '@/app-shell/chrome/desktop-window-chrome'

export function executionHostKey(
  file: Pick<OpenFile, 'externalSshTargetId' | 'operationProvenance'> & {
    id?: string
    mode?: OpenFile['mode']
    executionHostId?: OpenFile['executionHostId']
  },
  fallbackExecutionHostId?: string
): string | undefined {
  const sshTargetId = file.externalSshTargetId?.trim()
  const parsedPreviewHost =
    file.mode === 'markdown-preview' && file.id
      ? parseMarkdownPreviewFileId(file.id)?.executionHostId
      : undefined
  const parsedOwnedHost =
    !parsedPreviewHost && file.id
      ? parseExecutionHostId(parseOwnedEditorFileId(file.id)?.runtimeKey)
      : null
  const ownedSshHost = parsedOwnedHost?.kind === 'ssh' ? parsedOwnedHost.id : undefined
  const resolved =
    file.operationProvenance?.generation.route.executionHostId ??
    (sshTargetId
      ? toSshExecutionHostId(sshTargetId)
      : (file.executionHostId ?? parsedPreviewHost ?? ownedSshHost ?? fallbackExecutionHostId))
  return resolved ? (canonicalExecutionHostId(resolved) ?? resolved) : undefined
}

export function executionHostMatches(left: string | undefined, right: string | undefined): boolean {
  return !left || !right || left === right
}

/**
 * Shared Windows path spelling check after the caller verifies both paths are `isWindowsAbsolutePathLike`.
 * The caller supplies a lazy `isLocalWindows` resolver so non-matching tabs never pay connection-owner lookups.
 */
export function matchesWindowsPathSpelling(
  left: string,
  right: string,
  isLocalWindows: () => boolean,
  precomputedRightWindowsKey?: string
): boolean {
  // Superset gate: every equivalent drive or UNC spelling shares `editorBufferPathKey(path, true)`.
  const rightWindowsKey = precomputedRightWindowsKey ?? editorBufferPathKey(right, true)
  if (editorBufferPathKey(left, true) !== rightWindowsKey) {
    return false
  }
  if (!left.startsWith('//') && !right.startsWith('//')) {
    return true
  }
  if (isLocalWindows()) {
    return true
  }
  // Remote Windows UNC: explorer keeps `\\SERVER\share\...` while links normalize to `//SERVER/share/...`.
  // Require no backslashes on the `//` side so remote POSIX `//` paths with literal `\` never rewrite.
  if (left.startsWith('\\\\') && right.startsWith('//')) {
    return !right.includes('\\')
  }
  if (right.startsWith('\\\\') && left.startsWith('//')) {
    return !left.includes('\\')
  }
  return false
}

export function canReuseLocalWslAlias(
  state: AppState,
  existing: OpenFile,
  file: Pick<
    OpenFile,
    | 'filePath'
    | 'worktreeId'
    | 'runtimeEnvironmentId'
    | 'externalSshTargetId'
    | 'terminalArtifactGrantId'
    | 'operationProvenance'
  >,
  runtimeEnvironmentId: string | null | undefined,
  executionHostId?: string
): boolean {
  if (
    !isLocalWindowsDesktopClient() ||
    (runtimeEnvironmentId?.trim() || null) !== null ||
    existing.externalSshTargetId?.trim() ||
    file.externalSshTargetId?.trim() ||
    // Terminal artifact grants bind an exact canonical path string on the host.
    existing.terminalArtifactGrantId ||
    file.terminalArtifactGrantId
  ) {
    return false
  }
  const existingHost = executionHostKey(existing)
  const fileHost = executionHostKey(file, executionHostId)
  return (
    (!existingHost || existingHost === LOCAL_EXECUTION_HOST_ID) &&
    (!fileHost || fileHost === LOCAL_EXECUTION_HOST_ID) &&
    areLocalWindowsWslPathAliases(existing.filePath, file.filePath) &&
    getConnectionIdForFileFromState(state, file.worktreeId, file.filePath) === null &&
    getConnectionIdForFileFromState(state, existing.worktreeId, existing.filePath) === null
  )
}

export function canReuseWindowsPathSpellingAlias(
  state: AppState,
  existing: OpenFile,
  file: Pick<
    OpenFile,
    | 'filePath'
    | 'worktreeId'
    | 'runtimeEnvironmentId'
    | 'externalSshTargetId'
    | 'terminalArtifactGrantId'
    | 'operationProvenance'
  >,
  runtimeEnvironmentId: string | null | undefined,
  executionHostId?: string,
  precomputedFileWindowsKey?: string
): boolean {
  if (!isWindowsAbsolutePathLike(file.filePath) || !isWindowsAbsolutePathLike(existing.filePath)) {
    return false
  }
  // Terminal artifact grants verify grant.absolutePath === absolutePath on the host.
  if (existing.terminalArtifactGrantId || file.terminalArtifactGrantId) {
    return false
  }
  const existingExternalSsh = existing.externalSshTargetId?.trim() || null
  const fileExternalSsh = file.externalSshTargetId?.trim() || null
  if (existingExternalSsh !== fileExternalSsh) {
    return false
  }
  const existingHost = executionHostKey(existing)
  const fileHost = executionHostKey(file, executionHostId)
  if (existingHost && fileHost && existingHost !== fileHost) {
    return false
  }
  return matchesWindowsPathSpelling(
    existing.filePath,
    file.filePath,
    () =>
      isLocalWindowsDesktopClient() &&
      (runtimeEnvironmentId?.trim() || null) === null &&
      existingExternalSsh === null &&
      (!existingHost || existingHost === LOCAL_EXECUTION_HOST_ID) &&
      (!fileHost || fileHost === LOCAL_EXECUTION_HOST_ID) &&
      getConnectionIdForFileFromState(state, file.worktreeId, file.filePath) === null &&
      getConnectionIdForFileFromState(state, existing.worktreeId, existing.filePath) === null,
    precomputedFileWindowsKey
  )
}
