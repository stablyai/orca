import { workspaceMemberReason } from '@/lib/workspace/ownership/bot-member-limit'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import {
  assertEditorFileOperationCurrent,
  captureEditorFileOperationProvenance
} from '@/lib/editor/file-operations/editor-file-operation-provenance'
import { getEditorFileOperationContext } from '@/lib/editor/file-operations/editor-file-operation-owner'
import type { UntitledMarkdownFileInfo } from '@/lib/editor/file-operations/create-untitled-markdown'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { EditorFileOperationProvenance } from '@/lib/editor/file-operations/editor-file-operation-provenance'
import { resolveCreationTarget } from '../../tabs/tab-group-state'
import type { EditorSlice } from '../types/editor-slice'
import type { AppStoreGet, AppStoreSet } from '../../../types'

type UntitledFileCreationContext = {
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

export type UntitledFileOpenOptions = { isCurrentRequest?: () => boolean; placementFixed?: boolean }

/** Creates an untitled file at the owning workspace's root on its own host (local, SSH or a
 *  runtime) and opens it; null from `create` means the user cancelled. */
export async function createUntitledFileInActiveWorkspace(
  get: AppStoreGet,
  groupId: string | undefined,
  create: (context: UntitledFileCreationContext) => Promise<UntitledMarkdownFileInfo | null>,
  failureMessage: string,
  options?: UntitledFileOpenOptions
): Promise<boolean> {
  const state = get()
  const target = resolveCreationTarget(state, groupId)
  const worktreeId = target.worktreeId
  if (worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
    return createUntitledFloatingFile(get, target.groupId, create, failureMessage, options)
  }
  const worktree = worktreeId ? state.getKnownWorktreeById(worktreeId) : undefined
  if (!worktreeId || !worktree) {
    return false
  }
  const memberReason = workspaceMemberReason(state, worktreeId)
  if (memberReason) {
    toast.error(memberReason)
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
    return await openCreatedFile(get, fileInfo, groupId, options)
  } catch (err) {
    if (options?.isCurrentRequest?.() !== false) {
      toast.error(extractIpcErrorMessage(err, failureMessage))
    }
    return false
  }
}

async function openCreatedFile(
  get: AppStoreGet,
  file: UntitledMarkdownFileInfo | null,
  groupId: string | undefined,
  options?: UntitledFileOpenOptions
): Promise<boolean> {
  // A stat followed by delete can erase a concurrent writer's changes (#23772).
  if (!file || options?.isCurrentRequest?.() === false) {
    return false
  }
  const opened = await get().openFile(
    file,
    {
      preview: false,
      targetGroupId: groupId,
      focusEditor: true,
      suppressActiveRuntimeFallback: file.worktreeId === FLOATING_TERMINAL_WORKTREE_ID,
      requireShownForResult: true,
      newlyCreated: true,
      ...(options?.placementFixed ? { placementFixed: true } : {})
    },
    options?.isCurrentRequest
  )
  return Boolean(opened)
}

/** Floating files live in this app's own scratch directory, never on the focused runtime. */
async function createUntitledFloatingFile(
  get: AppStoreGet,
  groupId: string | undefined,
  create: (context: UntitledFileCreationContext) => Promise<UntitledMarkdownFileInfo | null>,
  failureMessage: string,
  options?: UntitledFileOpenOptions
): Promise<boolean> {
  try {
    const directory = await window.api.app.getFloatingMarkdownDirectory()
    if (!directory || options?.isCurrentRequest?.() === false) {
      return false
    }
    const fileInfo = await create({
      worktreePath: directory,
      worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      connectionId: undefined,
      target: { kind: 'local' }
    })
    return await openCreatedFile(get, fileInfo, groupId, options)
  } catch (err) {
    if (options?.isCurrentRequest?.() !== false) {
      toast.error(extractIpcErrorMessage(err, failureMessage))
    }
    return false
  }
}

/** Seeds `untitled<extension>` in the workspace that owns `groupId`. */
async function openSeededUntitledFile(
  get: AppStoreGet,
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
  _set: AppStoreSet,
  get: AppStoreGet
): Pick<EditorSlice, 'openNewPluginFileInActiveWorkspace' | 'openBlankFileInActiveWorkspace'> {
  return {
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
