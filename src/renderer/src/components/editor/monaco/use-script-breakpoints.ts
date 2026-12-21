import { useCallback, useEffect, useRef, type RefObject } from 'react'
import { editor } from 'monaco-editor'

export function useScriptBreakpoints(
  instance: editor.IStandaloneCodeEditor,
  expanded: boolean,
  session: RefObject<string | null>
) {
  const marks = useRef<editor.IEditorDecorationsCollection | null>(null)
  useEffect(() => {
    const collection = instance.createDecorationsCollection()
    marks.current = collection
    return () => {
      collection.clear()
      marks.current = null
    }
  }, [instance])
  const getLines = useCallback(
    () => [...new Set(marks.current?.getRanges().map((range) => range.startLineNumber))],
    []
  )
  const toggle = useCallback(
    (line: number) => {
      const lines = new Set(getLines())
      if (lines.has(line)) {
        lines.delete(line)
      } else {
        lines.add(line)
      }
      marks.current?.set(
        [...lines].map((n) => ({
          range: { startLineNumber: n, endLineNumber: n, startColumn: 1, endColumn: 1 },
          options: {
            glyphMarginClassName: 'orca-breakpoint',
            stickiness: editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges
          }
        }))
      )
    },
    [getLines]
  )
  useEffect(() => {
    if (!expanded) {
      return
    }
    const previous = instance.getOption(editor.EditorOption.glyphMargin)
    instance.updateOptions({ glyphMargin: true })
    const listener = instance.onMouseDown(({ target, event }) => {
      if (
        !session.current &&
        target.type === editor.MouseTargetType.GUTTER_GLYPH_MARGIN &&
        target.position &&
        event.leftButton
      ) {
        toggle(target.position.lineNumber)
      }
    })
    return () => {
      listener.dispose()
      instance.updateOptions({ glyphMargin: previous })
    }
  }, [expanded, instance, session, toggle])

  return { getLines, toggle }
}
