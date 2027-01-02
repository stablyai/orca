import type { editor as monacoEditor } from 'monaco-editor'

/** Monaco sizes notes to the longest line and scrolls them with the code; this fits them to the visible part. */
export function keepDiffCommentsInView(editor: monacoEditor.ICodeEditor): (() => void) | undefined {
  const layer = editor.getDomNode()?.querySelector('.view-zones')
  if (!layer) {
    return undefined
  }
  const place = (): void => {
    const { contentWidth } = editor.getLayoutInfo()
    // A card needs 136px for its buttons; with less, it moves with the code until its end shows.
    const left = Math.max(0, editor.getScrollLeft() + Math.min(0, contentWidth - 136))
    for (const note of layer.querySelectorAll<HTMLElement>('.orca-diff-comment-inline')) {
      note.style.left = `${left}px`
      note.style.maxWidth = `${Math.max(160, contentWidth)}px`
    }
  }
  place()
  const added = new MutationObserver(place)
  added.observe(layer, { childList: true })
  const layout = editor.onDidLayoutChange(place)
  const scroll = editor.onDidScrollChange((event) => {
    if (event.scrollLeftChanged) {
      place()
    }
  })
  return () => {
    added.disconnect()
    layout.dispose()
    scroll.dispose()
  }
}
