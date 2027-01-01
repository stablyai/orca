import type { AppState } from '../../../types'
import type { OpenFile } from '../types/open-file'
import {
  canonicalExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId
} from '#shared/execution-host/execution-host'
import { parseMarkdownPreviewFileId } from '#shared/workspace-layout/editor-tabs/markdown-preview-file-id'
import { parseOwnedEditorFileId } from '#shared/workspace-session/workspace-session-pane-ownership'
import { isWindowsAbsolutePathLike } from '#shared/file-access/cross-platform-path'
import { areLocalWindowsWslPathAliases } from '#shared/file-access/wsl-path-aliases'
import { editorBufferPathKey } from '../buffers/editor-buffer-identity'
import { getConnectionIdForFileFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import { resolveOwner } from '@/lib/workspace/ownership/resolve-owner'
import type { WorktreeOperationRouteState } from '@/lib/workspace/ownership/worktree-operation-route'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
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
  // An explicit external SSH target overrides the workspace's own provenance route.
  const resolved =
    (sshTargetId ? toSshExecutionHostId(sshTargetId) : undefined) ??
    file.operationProvenance?.generation.route.executionHostId ??
    file.executionHostId ??
    parsedPreviewHost ??
    ownedSshHost ??
    fallbackExecutionHostId
  return resolved ? (canonicalExecutionHostId(resolved) ?? resolved) : undefined
}

function isExplicitSshExecutionHost(hostId: string | undefined): boolean {
  return parseExecutionHostId(hostId)?.kind === 'ssh'
}

export function executionHostMatches(left: string | undefined, right: string | undefined): boolean {
  if (left && right) {
    return left === right
  }
  // Missing host evidence never authorizes matching or reassigning a tab across an explicit SSH host.
  return !isExplicitSshExecutionHost(left) && !isExplicitSshExecutionHost(right)
}

const focusFreeRouteStates = new WeakMap<AppState, WorktreeOperationRouteState>()

function focusFreeOwnerState(state: AppState): WorktreeOperationRouteState {
  let projected = focusFreeRouteStates.get(state)
  if (!projected) {
    projected = {
      settings: state.settings,
      runtimeEnvironments: state.runtimeEnvironments,
      folderWorkspaces: selectFolderWorkspaces(state),
      projectGroups: state.projectGroups,
      restoredRuntimeHostIdByWorkspaceSessionKey: state.restoredRuntimeHostIdByWorkspaceSessionKey,
      repos: state.repos,
      worktreesByRepo: selectWorktreesByRepo(state),
      detectedWorktreesByRepo: selectDetectedWorktreesByRepo(state),
      runtimeEnvironmentCatalogHydrated: state.runtimeEnvironmentCatalogHydrated,
      removedRuntimeEnvironmentIds: state.removedRuntimeEnvironmentIds,
      wslMovedProjects: state.wslMovedProjects,
      activeWorktreeId: null,
      activeWorkspaceExecutionHostId: null
    }
    focusFreeRouteStates.set(state, projected)
  }
  return projected
}

/** Resolve an existing tab's execution host from its stamps or (focus-free) the workspace catalog. */
export function resolveExistingEditorExecutionHost(
  state: AppState,
  open: OpenFile
): string | undefined {
  const direct = executionHostKey(open)
  if (direct) {
    return direct
  }
  const match = resolveOwner(focusFreeOwnerState(state), { workspaceId: open.worktreeId })
  if (match.kind !== 'resolved') {
    return undefined
  }
  if (match.owner.endpoint.kind === 'self') {
    return open.runtimeEnvironmentId?.trim() ? undefined : match.owner.at
  }
  if (open.runtimeEnvironmentId?.trim() === match.owner.endpoint.environmentId) {
    return match.owner.at === LOCAL_EXECUTION_HOST_ID
      ? toRuntimeExecutionHostId(match.owner.endpoint.environmentId)
      : match.owner.at
  }
  return undefined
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
  const existingHost = resolveExistingEditorExecutionHost(state, existing)
  const fileHost = executionHostKey(file, executionHostId)
  if (!executionHostMatches(existingHost, fileHost)) {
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
