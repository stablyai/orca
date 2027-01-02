import type { FileContent, InFlightContentRead } from './editor-panel-content-types'
import type { EditorPanelContentLoadOptions } from '../external-changes/useEditorPanelExternalContentEvents'
import type { RuntimeFileReadArgs } from '@/runtime/files/runtime-file-client-types'

const inFlightFileReads = new Map<string, InFlightContentRead<FileContent>>()

export function completeEditorPanelFileRead(
  result: FileContent,
  readArgs: RuntimeFileReadArgs,
  reloadNonce: number | undefined
): FileContent {
  const byteSource = result.isBinary
    ? result.terminalArtifactGrantId
      ? { ...readArgs, terminalArtifactGrantId: result.terminalArtifactGrantId }
      : readArgs
    : undefined
  // The shared read result cannot carry a particular tab's reload generation.
  return {
    ...result,
    ...(byteSource ? { byteSource } : {}),
    ...(result.mimeType === 'application/pdf' && reloadNonce !== undefined
      ? { fileContentReloadNonce: reloadNonce }
      : {})
  }
}

export function readEditorPanelFileContent(
  key: string,
  options: EditorPanelContentLoadOptions | undefined,
  startRead: () => Promise<FileContent>
): Promise<FileContent> {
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
    const promise = startRead()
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
