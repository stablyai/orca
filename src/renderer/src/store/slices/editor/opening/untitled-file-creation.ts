import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import {
  assertEditorFileOperationCurrent,
  captureEditorFileOperationProvenance
} from '@/lib/editor/file-operations/editor-file-operation-provenance'
import { getEditorFileOperationContext } from '@/lib/editor/file-operations/editor-file-operation-owner'
import { requestNewFile } from '@/lib/editor/file-operations/new-file-request'
import { dirname, getRelativePathInsideRoot, joinPath } from '@/lib/path'
import { createRuntimePath } from '@/runtime/files/mutations/runtime-file-mutation-client'
import { detectLanguage } from '../../../../../../shared/editor-language/editor-language-detect'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { EditorFileOperationProvenance } from '@/lib/editor/file-operations/editor-file-operation-provenance'
import { resolveCreationTarget } from '../../tabs/tab-group-state'
import type { EditorGet, EditorSet } from '../types/editor-set-get'
import type { EditorSlice } from '../types/editor-slice'

export type UntitledFileCreationContext = {
  worktreePath: string
  worktreeId: string
  connectionId: string | undefined
  target: RuntimeClientTarget
  /** Absent for the floating workspace, whose files no host owns. */
  operationProvenance?: EditorFileOperationProvenance
  expectedSshConnectionGeneration?: number
  expectedSshTargetId?: string
  expectedExecutionHostId?: 'local' | `ssh:${string}`
  assertOperationCurrent?: () => void
}

/** Creates on the owning workspace's host (local, SSH or a runtime) and opens the result; null means cancelled. */
export async function createUntitledFileInActiveWorkspace(
  get: EditorGet,
  groupId: string | undefined,
  create: (
    context: UntitledFileCreationContext
  ) => Promise<Parameters<EditorSlice['openFile']>[0] | null>,
  failureMessage: string
): Promise<boolean> {
  const state = get()
  const target = resolveCreationTarget(state, groupId)
  const worktreeId = target.worktreeId
  if (worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
    return createUntitledFloatingFile(get, target.groupId, create, failureMessage)
  }
  const worktree = worktreeId ? state.getKnownWorktreeById(worktreeId) : undefined
  if (!worktreeId || !worktree) {
    return false
  }
  try {
    const operationProvenance = captureEditorFileOperationProvenance(
      state,
      worktreeId,
      undefined,
      false
    )
    const operationContext = getEditorFileOperationContext(
      state,
      { worktreeId, operationProvenance },
      worktree.path
    )
    const fileInfo = await create({
      worktreePath: worktree.path,
      worktreeId,
      connectionId: operationContext.connectionId,
      target: operationContext.target,
      operationProvenance,
      expectedSshConnectionGeneration: operationContext.expectedSshConnectionGeneration,
      expectedSshTargetId: operationContext.expectedSshTargetId,
      expectedExecutionHostId: operationContext.expectedExecutionHostId,
      assertOperationCurrent: () =>
        assertEditorFileOperationCurrent(get(), worktreeId, operationProvenance)
    })
    if (!fileInfo) {
      return false
    }
    get().openFile(fileInfo, { preview: false, targetGroupId: groupId, focusEditor: true })
    return true
  } catch (err) {
    toast.error(extractIpcErrorMessage(err, failureMessage))
    return false
  }
}

/** Floating files live in this app's own scratch directory, never on the focused runtime. */
async function createUntitledFloatingFile(
  get: EditorGet,
  groupId: string | undefined,
  create: (
    context: UntitledFileCreationContext
  ) => Promise<Parameters<EditorSlice['openFile']>[0] | null>,
  failureMessage: string
): Promise<boolean> {
  try {
    const directory = await window.api.app.getFloatingMarkdownDirectory()
    if (!directory) {
      return false
    }
    const fileInfo = await create({
      worktreePath: directory,
      worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      connectionId: undefined,
      target: { kind: 'local' }
    })
    if (!fileInfo) {
      return false
    }
    get().openFile(fileInfo, {
      preview: false,
      targetGroupId: groupId,
      focusEditor: true,
      suppressActiveRuntimeFallback: true
    })
    return true
  } catch (err) {
    toast.error(extractIpcErrorMessage(err, failureMessage))
    return false
  }
}

/** Seeds `untitled<extension>` in the workspace that owns `groupId`. */
async function openSeededUntitledFile(
  get: EditorGet,
  extension: string,
  readContent: () => Promise<string>,
  groupId?: string
): Promise<boolean> {
  return createUntitledFileInActiveWorkspace(
    get,
    groupId,
    async (context) => {
      const { createUntitledMarkdownFile } = await loadChunkWithRetry(
        () => import('@/lib/editor/file-operations/create-untitled-markdown'),
        { reloadKey: 'untitled-file-creation', canRecover: () => false }
      )
      return createUntitledMarkdownFile(
        context.worktreePath,
        context.worktreeId,
        context.connectionId,
        context.target,
        {
          newFile: { extension, content: await readContent() },
          operationProvenance: context.operationProvenance,
          expectedSshTargetId: context.expectedSshTargetId,
          expectedSshConnectionGeneration: context.expectedSshConnectionGeneration,
          expectedExecutionHostId: context.expectedExecutionHostId,
          assertOperationCurrent: context.assertOperationCurrent
        }
      )
    },
    translate('auto.store.pluginNewFile.failed', "Couldn't create the file.")
  )
}

export function createPluginNewFileActions(
  _set: EditorSet,
  get: EditorGet
): Pick<
  EditorSlice,
  | 'openNewPluginFileInActiveWorkspace'
  | 'openBlankFileInActiveWorkspace'
  | 'openNewFileInActiveWorkspace'
> {
  return {
    openNewFileInActiveWorkspace: async (groupId) => {
      await createUntitledFileInActiveWorkspace(
        get,
        groupId,
        async (context) => {
          const state = get()
          const activeFile = state.openFiles.find(
            (file) =>
              file.id === state.activeFileIdByWorktree[context.worktreeId] &&
              file.worktreeId === context.worktreeId
          )
          const activeDirectory = activeFile ? dirname(activeFile.filePath) : null
          const relativePath = await requestNewFile({
            worktreePath: context.worktreePath,
            initialDirectory:
              activeDirectory &&
              getRelativePathInsideRoot(activeDirectory, context.worktreePath) !== null
                ? activeDirectory
                : context.worktreePath,
            disableBrowse: context.target.kind !== 'local' || Boolean(context.connectionId),
            create: async (path) => {
              context.assertOperationCurrent?.()
              await createRuntimePath(context, joinPath(context.worktreePath, path), 'file')
            }
          })
          if (relativePath === null) {
            return null
          }
          context.assertOperationCurrent?.()
          return {
            filePath: joinPath(context.worktreePath, relativePath),
            relativePath,
            worktreeId: context.worktreeId,
            language: detectLanguage(relativePath),
            operationProvenance: context.operationProvenance,
            mode: 'edit'
          }
        },
        translate('auto.store.newFile.failed', "Couldn't create the file.")
      )
    },
    openNewPluginFileInActiveWorkspace: async (newFile, groupId) => {
      const readTemplate = window.api?.plugins?.readNewFileTemplate
      if (!readTemplate) {
        return
      }
      await openSeededUntitledFile(
        get,
        newFile.extension,
        async () => {
          const content = await readTemplate({
            pluginKey: newFile.pluginKey,
            newFileId: newFile.id
          })
          if (content === null) {
            throw new Error(
              translate(
                'auto.store.pluginNewFile.unavailable',
                '{{value0}} is no longer available. Turn its plugin back on.',
                { value0: newFile.title }
              )
            )
          }
          return content
        },
        groupId
      )
    },
    openBlankFileInActiveWorkspace: async (extension) => {
      await openSeededUntitledFile(get, extension, async () => '')
    }
  }
}
