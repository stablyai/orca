import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  getRelativePathInsideWorktree,
  withSshMutationExpectation
} from '@/runtime/files/runtime-file-routing'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { assertRemoteWriteFitsOneRequest } from '@/runtime/files/mutations/runtime-file-mutation-client'
import { RuntimeConnectionChangedError } from '@/runtime/files/mutations/runtime-file-mutation-rpc'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { editorBufferIdOfView } from '@/store/slices/editor/buffers/editor-buffer-views'
import type { EditorFormatResult } from '../../../../../../shared/editor/formatting/editor-formatter'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import type { AppStoreApi } from '../queue/editor-save-queue-contract'
import type { EditorSaveTrigger } from '../queue/editor-save-disk-precondition'
import { hasEditorBytesDraft } from '../bytes/editor-bytes-documents'
import { adoptEditorSaveText } from './editor-save-text-transform'

export function editorFormatOnSave(
  store: AppStoreApi,
  file: OpenFile,
  context: RuntimeFileOperationArgs,
  trigger: EditorSaveTrigger,
  text: string,
  assertCurrent: (provenRuntimeId?: string) => void,
  onProvenRuntime?: (runtimeId: string) => void
): Promise<string> | null {
  if (hasEditorBytesDraft(file.id)) {
    return null
  }
  const recordId = editorBufferIdOfView(store.getState(), file.id)
  let provenRuntimeId: string | undefined
  const formatted = formatTextOnSave(
    store.getState,
    file,
    context,
    trigger,
    text,
    assertCurrent,
    (runtimeId) => {
      provenRuntimeId = runtimeId
      onProvenRuntime?.(runtimeId)
    }
  )
  return (
    formatted?.then((after) =>
      adoptEditorSaveText(store, recordId, text, after, () => assertCurrent(provenRuntimeId))
    ) ?? null
  )
}

/** The text to write for a save, or null when this save is not formatted. A failure is reported and keeps the text. */
export function formatTextOnSave(
  getState: AppStoreApi['getState'],
  file: Pick<OpenFile, 'id' | 'filePath' | 'relativePath'>,
  context: RuntimeFileOperationArgs,
  trigger: EditorSaveTrigger,
  text: string,
  assertCurrent: (provenRuntimeId?: string) => void,
  onProvenRuntime?: (runtimeId: string) => void
): Promise<string> | null {
  const worktreeId = context.worktreeId
  if (getState().settings?.editorFormatOnSave !== true || trigger === 'restart' || !worktreeId) {
    return null
  }
  const relativePath = getRelativePathInsideWorktree(context.worktreePath, file.filePath)
  if (relativePath === null) {
    return null
  }
  return (async () => {
    let result: EditorFormatResult
    let admittedRuntimeId: string | undefined
    let answeredRuntimeId: string | undefined
    try {
      if (context.target.kind === 'environment') {
        assertRemoteWriteFitsOneRequest(text)
      }
      result = await callRuntimeRpc(
        context.target,
        'files.formatText',
        withSshMutationExpectation(context, {
          worktree: toRuntimeWorktreeSelector(worktreeId),
          relativePath,
          content: text
        }),
        {
          timeoutMs: 15_000,
          expectedEnvironmentPairingRevision: context.expectedEnvironmentPairingRevision,
          pinCompatibilityRuntimeId: true,
          beforeSend: (runtimeId) => {
            admittedRuntimeId = runtimeId
            assertCurrent(runtimeId)
          },
          answeredBy: (runtimeId) => {
            answeredRuntimeId = runtimeId
          }
        }
      )
    } catch (error) {
      assertCurrent(admittedRuntimeId)
      toast.error(
        translate(
          'components.editor.formatOnSave.failed',
          'Could not format {{file}}. Saving without formatting: {{reason}}',
          {
            file: file.relativePath,
            reason: errorMessage(error)
          }
        ),
        { id: `format-on-save:${file.id}` }
      )
      return text
    }
    if (
      context.target.kind === 'environment' &&
      admittedRuntimeId !== undefined &&
      answeredRuntimeId !== undefined &&
      answeredRuntimeId !== admittedRuntimeId
    ) {
      throw new RuntimeConnectionChangedError()
    }
    const provenRuntimeId =
      context.target.kind === 'environment' ? (answeredRuntimeId ?? admittedRuntimeId) : undefined
    assertCurrent(provenRuntimeId)
    if (provenRuntimeId !== undefined) {
      onProvenRuntime?.(provenRuntimeId)
    }
    return result.kind === 'formatted' ? result.text : text
  })()
}
