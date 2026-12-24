import { readEditorCsvFileContent } from '../csv/preview/csv-file-content'
import { getRuntimeFileReadScope } from '@/runtime/files/runtime-file-routing'
import type { RuntimeFileReadArgs } from '@/runtime/files/runtime-file-client-types'
import type { EditorFileOperationProvenance } from '@/lib/editor/file-operations/editor-file-operation-provenance'
import type { FileContent, InFlightContentRead } from './editor-panel-content-types'
import type { EditorPanelContentLoadOptions } from '../external-changes/useEditorPanelExternalContentEvents'

const inFlightFileReads = new Map<string, InFlightContentRead<FileContent>>()

export function readEditorPanelFileContent(
  args: RuntimeFileReadArgs,
  options: EditorPanelContentLoadOptions | undefined,
  {
    allowPagedPreview,
    provenance
  }: {
    allowPagedPreview: boolean
    provenance?: EditorFileOperationProvenance
  }
): Promise<FileContent> {
  const { target, ...request } = args
  const scope = getRuntimeFileReadScope(target, args.connectionId)
  const key = JSON.stringify([scope, request, provenance, allowPagedPreview])
  const registeredRead = inFlightFileReads.get(key)
  if (
    options?.force &&
    (options.externalEventGeneration === undefined ||
      registeredRead?.externalEventGeneration !== options.externalEventGeneration)
  ) {
    // Forced reloads must bypass reads started before the external change.
    inFlightFileReads.delete(key)
  }
  let pending = inFlightFileReads.get(key)
  if (!pending) {
    const promise = readEditorCsvFileContent(args, allowPagedPreview)
    pending = { externalEventGeneration: options?.externalEventGeneration, promise }
    inFlightFileReads.set(key, pending)
    queueMicrotask(() => {
      if (inFlightFileReads.get(key) === pending) {
        inFlightFileReads.delete(key)
      }
    })
  }
  return pending.promise
}
