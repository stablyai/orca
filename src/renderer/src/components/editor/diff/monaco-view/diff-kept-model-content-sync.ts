import type { editor } from 'monaco-editor'
import type { RefObject } from 'react'
import { syncContentOnMount } from '../../model-lifetime/buffer-text/monaco-content-sync'
import { diffModifiedModelText } from './diff-model-file-text'
import { withoutByteOrderMark } from '../../../../../../shared/text/byte-order-mark'

// Read-only tabs refuse drafts, so their Changes typing lives only in the kept model, never in the props.
const lastShownModifiedContent = new WeakMap<editor.ITextModel, string>()

/** Kept models are reused without @monaco-editor/react's initial value sync, so a remount would show stale text. */
export function syncKeptDiffModelsOnMount(
  diffEditor: editor.IStandaloneDiffEditor,
  contentRef: RefObject<{ originalContent: string; modifiedContent: string; savedContent: string }>
): void {
  const { originalContent, modifiedContent, savedContent } = contentRef.current
  // setValue is several times cheaper than a full-range edit, and stale undo entries would corrupt the file.
  syncContentOnMount(
    diffEditor.getOriginalEditor(),
    withoutByteOrderMark(originalContent),
    'reset-history'
  )
  const modifiedEditor = diffEditor.getModifiedEditor()
  let modifiedModel = modifiedEditor.getModel()
  // Same text as last time: any difference is unsaved Changes typing, which a reset would discard.
  if (!modifiedModel || lastShownModifiedContent.get(modifiedModel) !== modifiedContent) {
    syncContentOnMount(
      modifiedEditor,
      diffModifiedModelText(savedContent, modifiedContent),
      'reset-history'
    )
  }
  modifiedEditor.onDidChangeModel(() => {
    // The swapped-out model's last text is unknown here, so its next mount compares in full.
    if (modifiedModel) {
      lastShownModifiedContent.delete(modifiedModel)
    }
    modifiedModel = modifiedEditor.getModel()
  })
  modifiedEditor.onDidDispose(() => {
    if (modifiedModel) {
      lastShownModifiedContent.set(modifiedModel, contentRef.current.modifiedContent)
    }
  })
}
