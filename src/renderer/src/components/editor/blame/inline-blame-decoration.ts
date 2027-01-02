import type { editor } from 'monaco-editor'
import { monaco } from '@/lib/editor/monaco/monaco-setup'
import type { LineBlame } from './git-blame-line-store'
import { blameHoverMarkdown, formatLineBlameSummary } from './git-blame-presentation'

// The gap is part of the injected text, not a CSS margin, so the caret at the start of it stays
// flush with the code. Non-breaking spaces never render as `renderWhitespace` dots.
const INLINE_BLAME_GAP = '\u00a0'.repeat(5)

/** The annotation after the end of the line; `endColumn` is the line's last column. */
export function inlineBlameDecoration(
  line: LineBlame,
  lineNumber: number,
  endColumn: number
): editor.IModelDeltaDecoration {
  return {
    range: {
      startLineNumber: lineNumber,
      startColumn: endColumn,
      endLineNumber: lineNumber,
      endColumn
    },
    options: {
      showIfCollapsed: true,
      after: {
        content: INLINE_BLAME_GAP + formatLineBlameSummary(line),
        inlineClassName: 'orca-git-blame-inline',
        // End and clicks past the line end would otherwise put the caret after the blame.
        cursorStops: monaco.editor.InjectedTextCursorStops.Left
      },
      ...(line.kind === 'commit' ? { hoverMessage: blameHoverMarkdown(line.commit) } : {})
    }
  }
}
