import type { editor } from 'monaco-editor'

// Why: view zones are as wide as the longest code line, so cards must be capped to the visible column.
export function trackDiffCommentCardWidth(codeEditor: editor.ICodeEditor): () => void {
  const apply = (): void => {
    const { contentWidth, verticalScrollbarWidth } = codeEditor.getLayoutInfo()
    codeEditor
      .getDomNode()
      ?.style.setProperty(
        '--orca-diff-comment-visible-width',
        `${contentWidth - verticalScrollbarWidth}px`
      )
  }
  apply()
  const subscription = codeEditor.onDidLayoutChange(apply)
  return () => subscription.dispose()
}
