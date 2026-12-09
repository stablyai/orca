import type { editor } from 'monaco-editor'
import type { EditorLineEnding } from '../../../../../../shared/editor/saving/editor-end-of-line'

function countOf(content: string, search: string): number {
  let count = 0
  for (
    let at = content.indexOf(search);
    at !== -1;
    at = content.indexOf(search, at + search.length)
  ) {
    count++
  }
  return count
}

/** The ending a fresh load of `content` gets: CRLF when more than half of its breaks hold a CR. */
function freshLoadLineEnding(content: string): EditorLineEnding | null {
  if (!content.includes('\r')) {
    return content.includes('\n') ? '\n' : null
  }
  // Native indexOf scans run several times faster than a charCode loop over a large file.
  const cr = countOf(content, '\r')
  const breaks = cr + countOf(content, '\n') - countOf(content, '\r\n')
  return cr > breaks / 2 ? '\r\n' : '\n'
}

/** Gives the model the ending a fresh load of disk text would; returns whether it changed. */
export function adoptDiskLineEnding(model: editor.ITextModel, content: string): boolean {
  const eol = freshLoadLineEnding(content)
  if (!eol || model.getEOL() === eol) {
    return false
  }
  // Why: undo entries hold offsets in the old ending, which a bare setEOL strands. The switch is
  // its own step because Redo applies a step's edits before its ending, so edits sharing the step
  // would land at new-ending offsets in old-ending text.
  model.pushStackElement()
  // Literal EndOfLineSequence values (LF = 0, CRLF = 1) keep this free of the Monaco runtime.
  model.pushEOL(eol === '\r\n' ? 1 : 0)
  model.pushStackElement()
  return true
}
