import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { AppStoreApi } from '../queue/editor-save-queue-contract'
import type { EditorSaveRequest } from '../queue/editor-save-slots'
import type { EditorSaveOperation } from '../queue/editor-save-disk-precondition'
import { EditorSaveDiscardedError } from '../flush/editor-discard-epoch'
import { editorFormatOnSave } from './editor-format-on-save'
import { editorSavePluginHook } from './editor-save-plugin-hook'

export function editorSaveTransform(
  store: AppStoreApi,
  file: OpenFile,
  request: EditorSaveRequest,
  text: string,
  operation?: EditorSaveOperation,
  onProvenRuntime?: (runtimeId: string) => void
): Promise<string> | null {
  if (!('operation' in request.invocation)) {
    throw request.invocation.error
  }
  const activeOperation = operation ?? request.invocation.operation
  const formatted = editorFormatOnSave(
    store,
    file,
    activeOperation.mutationContext(),
    request.trigger,
    text,
    (provenRuntimeId) => {
      activeOperation.assertAuthorityCurrent(provenRuntimeId)
      if (request.discardGeneration.discarded) {
        throw new EditorSaveDiscardedError()
      }
    },
    onProvenRuntime
  )
  const hook = (content: string) => editorSavePluginHook(store, file, request.trigger, content)
  return formatted ? formatted.then((content) => hook(content) ?? content) : hook(text)
}
