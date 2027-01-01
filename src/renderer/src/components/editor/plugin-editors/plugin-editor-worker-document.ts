import { hmac } from '@noble/hashes/hmac'
import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import {
  parseRoutableExecutionHostId,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  isWindowsAbsolutePathLike,
  relativePathInsideRoot,
  resolveRuntimePath
} from '#shared/file-access/cross-platform-path'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { PluginEditorDocument } from '#shared/plugins/workers/plugin-panel-bridge-protocol'
import { pluginWorkspaceId } from '#shared/plugins/workers/plugin-host-api-workspace-methods'
import {
  resolveQualifiedIndexedFolderWorkspace,
  selectFolderWorkspaceCopies
} from '@/store/folder-workspaces/folder-workspace-record-index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { AppState } from '@/store/types'
import { resolveEditorModelOwner } from '@/lib/editor/monaco/editor-model-owner'

const windowSalt = createNonSecureContextUuid()

/** Legacy tab IDs can contain paths. Keep their identity opaque across frame remounts. */
export function pluginEditorDocumentId(tabId: string): string {
  return bytesToHex(hmac(sha256, windowSalt, tabId))
}

/** Identify this view's file, including when a different workspace is focused. */
export function pluginEditorWorkerDocument(
  state: AppState,
  file: OpenFile
): PluginEditorDocument | undefined {
  if (file.isUntitled || file.worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
    return
  }
  const owner = resolveEditorModelOwner(file, state)
  const host = parseRoutableExecutionHostId(owner.hostId)
  if (!host) {
    return
  }
  const scope = parseWorkspaceKey(file.worktreeId)
  if (scope?.type === 'folder') {
    // The paired server owns the catalog row for its nested SSH folder.
    const folderHost =
      host.kind === 'ssh' && owner.environmentId
        ? toRuntimeExecutionHostId(owner.environmentId)
        : host.id
    const row = resolveQualifiedIndexedFolderWorkspace(state, scope.folderWorkspaceId, folderHost)
    if (
      row.kind !== 'selected' ||
      (host.kind === 'ssh' && row.value.connectionId !== host.targetId) ||
      (file.operationProvenance?.generation.authority?.at === 'local' && row.value.connectionId)
    ) {
      return
    }
    const folder = row.value.workspace
    // workspace.list exposes the recorded host, which legacy rows can omit.
    const hostId = folder.executionHostId ?? null
    const copies = selectFolderWorkspaceCopies(state, scope.folderWorkspaceId)
    if (copies.some((copy) => copy !== folder && (copy.executionHostId ?? null) === hostId)) {
      return
    }
    return editorDocument(file.filePath, folder.folderPath, file.worktreeId, hostId)
  }
  const worktree = state.getKnownWorktreeById(file.worktreeId, host.id)
  if (worktree) {
    return editorDocument(
      file.filePath,
      worktree.path,
      pluginWorkspaceId({ id: worktree.id, identityKey: worktree.identity?.key }),
      worktree.hostId ?? null
    )
  }
  return undefined
}

function editorDocument(
  filePath: string,
  root: string,
  workspaceId: string,
  hostId: string | null
): PluginEditorDocument | undefined {
  const file = resolveRuntimePath(
    root,
    filePath,
    isWindowsAbsolutePathLike(root) ? 'windows' : 'posix'
  )
  const path = relativePathInsideRoot(root, file)
  return path ? { workspaceId, path, hostId } : undefined
}
