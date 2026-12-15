import { requestEditorFileSave } from '@/components/editor/autosave/editor-autosave'
import { captureEditorDiscardGeneration } from '@/components/editor/save/flush/editor-discard-epoch'
import { editorBufferIdOfView } from '@/store/slices/editor/buffers/editor-buffer-views'
import type { AppStoreApi } from '@/components/editor/save/queue/editor-save-queue-contract'
import { isEditorWritableView } from '@/components/editor/save/queue/editor-save-writer-view'
import { acquireEditorFileOperation } from '@/lib/editor/file-operations/editor-file-operation-owner'
import { readRuntimeDirectory } from '@/runtime/files/reads/runtime-directory-read'
import { statRuntimePath } from '@/runtime/files/metadata/runtime-file-metadata-client'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import {
  isWindowsAbsolutePathLike,
  normalizeRuntimePathSeparators,
  resolveRuntimePath
} from '../../../../../shared/file-access/cross-platform-path'
import type {
  PluginViewReply,
  PluginViewRequest
} from '../../../../../shared/plugins/view/plugin-view-protocol'
import { focusedEditorWorkspace, workspaceEditorPath } from './plugin-active-editor'

async function checkFile(
  context: RuntimeFileOperationArgs,
  root: string,
  path: string,
  filePath: string
): Promise<boolean> {
  const expected = resolveRuntimePath(root, path)
  const normalized = (value: string) =>
    isWindowsAbsolutePathLike(root) ? normalizeRuntimePathSeparators(value) : value
  if (normalized(expected) !== normalized(filePath)) {
    return false
  }
  if (context.target.kind !== 'environment' && !context.connectionId) {
    const link = await window.api.fs.findSymlinkBelowRoot({
      rootPath: root,
      path: filePath,
      which: 'first'
    })
    return link === null && !(await statRuntimePath(context, filePath)).isDirectory
  }
  // Remote hosts report links in directory entries, but a stat follows them.
  let directory = root
  const parts = path.split('/')
  for (const [index, part] of parts.entries()) {
    const entries = await readRuntimeDirectory(context, directory, { followSymlinks: false })
    const entry = entries.find((candidate) => candidate.name === part)
    const directoryExpected = index < parts.length - 1
    if (entry?.isSymlink !== false || entry.isDirectory !== directoryExpected) {
      return false
    }
    directory = resolveRuntimePath(directory, part)
  }
  return true
}

export async function savePluginEditorFile(
  request: Extract<PluginViewRequest, { kind: 'save-file' }>,
  store: AppStoreApi
): Promise<PluginViewReply> {
  const { requestId, worktreeId, root, relativePath } = request
  const refused = {
    requestId,
    ok: false as const,
    code: 'action_failed',
    message: 'Could not save this file. It must be open, writable and inside the focused workspace.'
  }
  const target = () => {
    const state = store.getState()
    const focused = focusedEditorWorkspace(state)
    if (
      !root ||
      !focused ||
      focused.executionHostId !== request.executionHostId ||
      focused.workspace.id !== worktreeId ||
      focused.workspace.path !== root
    ) {
      return undefined
    }
    return state.openFiles.find(
      (file) =>
        isEditorWritableView(file) &&
        !file.pendingOwnerMigration &&
        !file.externalMutation &&
        workspaceEditorPath(file, focused.workspace) === relativePath
    )
  }
  try {
    const file = target()
    if (!file) {
      return refused
    }
    const operation = acquireEditorFileOperation(store.getState, file)
    const recordId = editorBufferIdOfView(store.getState(), file.id)
    const generation = captureEditorDiscardGeneration(recordId)
    const checkTarget = async (): Promise<string[]> => {
      const context = operation.mutationContext()
      if (
        context.worktreePath !== root ||
        !(await checkFile(context, root, relativePath, file.filePath)) ||
        !(await window.api.plugins?.isEditorSaveActive?.(requestId))
      ) {
        throw new Error(refused.message)
      }
      operation.assertCurrent()
      if (generation.discarded || target()?.id !== file.id) {
        throw new Error(refused.message)
      }
      return [requestId]
    }
    await checkTarget()
    await requestEditorFileSave({ fileId: file.id, beforeWrite: checkTarget })
    const saved = target()
    return saved?.id === file.id && !saved.isDirty ? { requestId, ok: true } : refused
  } catch {
    // File-system and hook errors can include absolute paths or document text.
    return refused
  }
}
