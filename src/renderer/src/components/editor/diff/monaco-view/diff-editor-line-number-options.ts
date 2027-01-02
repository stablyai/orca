import type { editor, IDisposable } from 'monaco-editor'

export function applyDiffEditorLineNumberOptions(
  diffEditor: editor.IStandaloneDiffEditor,
  sideBySide: boolean
): IDisposable {
  const originalLineNumbers: editor.LineNumbersType = sideBySide ? 'on' : 'off'
  const originalEditor = diffEditor.getOriginalEditor()

  const reapplyIfNeeded = (): void => {
    if (originalEditor.getRawOptions().lineNumbers !== originalLineNumbers) {
      originalEditor.updateOptions({ lineNumbers: originalLineNumbers })
    }
  }

  // Monaco 0.55 shares diff line-number options; override only the original pane, as Vim sets the modified one.
  reapplyIfNeeded()

  // The React wrapper reapplies parent options on render; reassert per-pane policy after configuration changes overwrite it.
  return originalEditor.onDidChangeConfiguration(reapplyIfNeeded)
}
