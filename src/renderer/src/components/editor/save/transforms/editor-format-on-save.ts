import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { editorBufferIdOfView } from '@/store/slices/editor/buffers/editor-buffer-views'
import type { AppStoreApi } from '../queue/editor-save-queue-contract'
import type { EditorSaveTrigger } from '../queue/editor-save-disk-precondition'
import { hasEditorBytesDraft } from '../bytes/editor-bytes-documents'
import { requestProjectFormatter } from './requestProjectFormatter'
import { adoptEditorSaveText } from './editor-save-text-transform'

export function editorFormatOnSave(
  store: AppStoreApi,
  file: OpenFile,
  context: RuntimeFileOperationArgs,
  trigger: EditorSaveTrigger,
  text: string,
  assertCurrent: () => void
): Promise<string> | null {
  if (
    store.getState().settings?.editorFormatOnSave !== true ||
    trigger === 'restart' ||
    hasEditorBytesDraft(file.id) ||
    !context.worktreeId
  ) {
    return null
  }
  const recordId = editorBufferIdOfView(store.getState(), file.id)
  return (async () => {
    const result = await requestProjectFormatter(context, file.filePath, text, assertCurrent).catch(
      (error: unknown) => {
        assertCurrent()
        toast.error(
          translate(
            'components.editor.formatOnSave.failed',
            'Could not format {{file}}. Saving without formatting: {{reason}}',
            {
              file: file.relativePath,
              reason: error instanceof Error ? error.message : String(error)
            }
          ),
          { id: `format-on-save:${file.id}` }
        )
        return undefined
      }
    )
    return result?.kind === 'formatted'
      ? adoptEditorSaveText(store, recordId, text, result.text, assertCurrent)
      : text
  })()
}
