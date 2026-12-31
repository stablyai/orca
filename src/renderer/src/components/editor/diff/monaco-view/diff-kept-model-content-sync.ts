import type { editor } from 'monaco-editor'
import { useLayoutEffect, useRef, type RefObject } from 'react'
import { hasByteOrderMark } from '#shared/text/byte-order-mark'
import { restoreDiffLeadingCharacter } from './diff-model-file-text'
import {
  syncContentOnMount,
  syncContentUpdate
} from '../../model-lifetime/buffer-text/monaco-content-sync'
import {
  beginProgrammaticContentSync,
  endProgrammaticContentSync
} from '../../model-lifetime/buffer-text/monaco-programmatic-sync'

// Read-only tabs refuse drafts, so their Changes typing lives only in the kept model, never in the props.
const lastShownModifiedContent = new WeakMap<editor.ITextModel, string>()

/** Kept models are reused without @monaco-editor/react's initial value sync, so a remount would show stale text. */
export function syncKeptDiffModelsOnMount(
  diffEditor: editor.IStandaloneDiffEditor,
  contentRef: RefObject<{ originalContent: string; modelText: string }>
): void {
  const { originalContent, modelText: shown } = contentRef.current
  // setValue is several times cheaper than a full-range edit, and stale undo entries would corrupt the file.
  syncContentOnMount(diffEditor.getOriginalEditor(), originalContent, 'reset-history')
  const modifiedEditor = diffEditor.getModifiedEditor()
  let modifiedModel = modifiedEditor.getModel()
  // Same text as last time: any difference is unsaved Changes typing, which a reset would discard.
  if (!modifiedModel || lastShownModifiedContent.get(modifiedModel) !== shown) {
    syncContentOnMount(modifiedEditor, shown, 'reset-history', modifiedEditor.getValue())
    restoreDiffLeadingCharacter(modifiedModel, shown)
  }
  modifiedEditor.onDidChangeModel(() => {
    // The swapped-out model's last text is unknown here, so its next mount compares in full.
    if (modifiedModel) {
      lastShownModifiedContent.delete(modifiedModel)
    }
    modifiedModel = modifiedEditor.getModel()
    restoreDiffLeadingCharacter(modifiedModel, contentRef.current.modelText)
  })
  modifiedEditor.onDidDispose(() => {
    if (modifiedModel) {
      lastShownModifiedContent.set(modifiedModel, contentRef.current.modelText)
    }
  })
}

/** Writes only the changed lines, which moves the caret with its text, and does not report them as typing. */
function showOutsideText(
  modifiedEditor: editor.IStandaloneCodeEditor,
  model: editor.ITextModel,
  text: string,
  diskText: boolean
): void {
  const key = model.uri.toString()
  beginProgrammaticContentSync(key)
  try {
    syncContentUpdate(modifiedEditor, text, 'undoable', { diskText })
  } finally {
    endProgrammaticContentSync(key)
  }
}

/**
 * Brings a formatted save or an agent's change into the modified model.
 * Why layout: @monaco-editor/react replaces the whole text in a passive effect, which leaves the
 * caret at the end of the file, so the next typed words land there. It now finds the text in place.
 * With `diskText`, the model also takes the line ending of the file.
 */
export function useDiffModelContentUpdate(
  modifiedEditor: editor.IStandaloneCodeEditor | null,
  modelKey: string,
  modelText: string,
  diskText = false
): void {
  const shownRef = useRef({ modelKey, modelText })
  useLayoutEffect(() => {
    const shown = shownRef.current
    shownRef.current = { modelKey, modelText }
    const model = modifiedEditor?.getModel()
    // Mounts and file switches reconcile on their own; a kept model may hold typing no prop carries.
    if (
      modifiedEditor &&
      model &&
      shown.modelKey === modelKey &&
      shown.modelText !== modelText &&
      // syncContentUpdate would take a U+FEFF that is text here for the file's marker.
      !hasByteOrderMark(modelText)
    ) {
      showOutsideText(modifiedEditor, model, modelText, diskText)
    }
  }, [modifiedEditor, modelKey, modelText, diskText])
}
