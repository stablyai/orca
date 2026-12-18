import { useEffect, useLayoutEffect } from 'react'
import type { IDisposable, editor } from 'monaco-editor'
import type { EditorLineEnding } from '../../../../../../shared/editor/saving/editor-end-of-line'
import {
  keepsEditorDefaultLineEnding,
  trackNewModelLineEnding
} from '../../model-lifetime/buffer-text/editor-new-model-line-ending'
import { adoptDiskLineEnding } from '../../model-lifetime/buffer-text/disk-line-ending'
import { isTabShowingDiskText } from '../../model-lifetime/buffer-text/editor-stale-mount-guard'
import { markExistingFileModel } from '../../model-lifetime/buffer-text/existing-file-line-ending'
import {
  beginProgrammaticContentSync,
  endProgrammaticContentSync,
  isProgrammaticContentSyncInFlight
} from '../../model-lifetime/buffer-text/monaco-programmatic-sync'

// Why per model: a diff swaps its modified model without remounting the editor.
const syncKeyOf = (model: editor.ITextModel): string => model.uri.toString()

/** Keeps a diff's modified models, across model swaps, on the code editor's new-file line ending. */
export function useDiffModelLineEnding(
  modifiedEditor: editor.ICodeEditor | null,
  lineEnding: EditorLineEnding | null,
  language: string
): void {
  const modelLineEnding = keepsEditorDefaultLineEnding(language) ? null : lineEnding
  useEffect(() => {
    if (!modifiedEditor) {
      return
    }
    let tracker: IDisposable | null = null
    const trackModel = (): void => {
      tracker?.dispose()
      const model = modifiedEditor.getModel()
      tracker = model ? trackNewModelLineEnding(model, modelLineEnding, syncKeyOf(model)) : null
    }
    trackModel()
    const modelSub = modifiedEditor.onDidChangeModel(trackModel)
    return () => {
      modelSub.dispose()
      tracker?.dispose()
    }
  }, [modifiedEditor, modelLineEnding])
}

/**
 * Gives the modified model the ending of incoming disk text, as the code editor's reload does.
 * Why layout: @monaco-editor/react writes the new text in a passive effect, as a full-range edit
 * that takes the model's ending, so a one-line model held on CRLF would turn an LF file CRLF.
 */
export function useDiffModelDiskLineEnding(
  modifiedEditor: editor.ICodeEditor | null,
  fileId: string | undefined,
  modifiedContent: string
): void {
  useLayoutEffect(() => {
    const model = modifiedEditor?.getModel()
    if (!model || fileId === undefined || !isTabShowingDiskText(fileId)) {
      return
    }
    adoptDiffDiskLineEnding(model, modifiedContent)
  }, [modifiedEditor, fileId, modifiedContent])
}

function adoptDiffDiskLineEnding(model: editor.ITextModel, diskText: string): void {
  const syncKey = syncKeyOf(model)
  beginProgrammaticContentSync(syncKey)
  try {
    if (adoptDiskLineEnding(model, diskText)) {
      // The file's breaks are not typed ones; the new-file ending must not switch them back.
      markExistingFileModel(model)
    }
  } finally {
    endProgrammaticContentSync(syncKey)
  }
}

/** The modified side's user edits; the new-file ending and disk adoption switches are not edits. */
export function onDiffModelEdit(
  modifiedEditor: editor.ICodeEditor,
  listener: (event: editor.IModelContentChangedEvent) => void
): IDisposable {
  return modifiedEditor.onDidChangeModelContent((event) => {
    const model = modifiedEditor.getModel()
    if (!model || !isProgrammaticContentSyncInFlight(syncKeyOf(model))) {
      listener(event)
    }
  })
}
