import type * as Monaco from 'monaco-editor'

/**
 * Monaco sends typing to the first editor that believes it has text focus. While the window isn't
 * focused the browser sends no blur events, so an editor left behind then (say, by a workspace
 * switch) still believes it. Tell it before the newly focused one takes any input.
 */
export function installMonacoStaleFocusRelease(monaco: {
  editor: Pick<typeof Monaco.editor, 'getEditors'>
}): () => void {
  const releaseStaleFocus = (): void => {
    for (const editor of monaco.editor.getEditors()) {
      if (!editor.hasTextFocus()) {
        continue
      }
      const node = editor.getDomNode()
      // A peek or inline editor nests inside another editor's node.
      const input = [
        ...(node?.querySelectorAll('.native-edit-context, textarea.inputarea') ?? [])
      ].find((candidate) => candidate.closest('.monaco-editor') === node)
      if (input && input !== document.activeElement) {
        input.dispatchEvent(new FocusEvent('blur'))
      }
    }
  }
  // Capture also sees each element's own focus event, ahead of Monaco's handler.
  window.addEventListener('focus', releaseStaleFocus, true)
  return () => window.removeEventListener('focus', releaseStaleFocus, true)
}
