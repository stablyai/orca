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

type CountedDiskText = { content: string; eol: EditorLineEnding | null }

// Why per model: retained models outlive editor mounts, so each remount of unchanged disk text
// would otherwise recount a mixed-ending file's breaks.
const lastCountedDiskText = new WeakMap<editor.ITextModel, CountedDiskText>()

function diskLineEnding(model: editor.ITextModel, content: string): EditorLineEnding | null {
  const last = lastCountedDiskText.get(model)
  if (last?.content === content) {
    return last.eol
  }
  const eol = freshLoadLineEnding(content)
  lastCountedDiskText.set(model, { content, eol })
  return eol
}

/** Gives the model the ending a fresh load of disk text would; returns whether it changed. */
export function adoptDiskLineEnding(model: editor.ITextModel, content: string): boolean {
  const eol = diskLineEnding(model, content)
  if (!eol || model.getEOL() === eol) {
    return false
  }
  // Why: once the model switches, the next reload in this ending skips the count, so a kept entry
  // would only pin a stale copy of the old file text.
  lastCountedDiskText.delete(model)
  // Why: undo entries hold offsets in the old ending, which a bare setEOL strands. The switch is
  // its own step because Redo applies a step's edits before its ending, so edits sharing the step
  // would land at new-ending offsets in old-ending text.
  model.pushStackElement()
  // Literal EndOfLineSequence values (LF = 0, CRLF = 1) keep this free of the Monaco runtime.
  model.pushEOL(eol === '\r\n' ? 1 : 0)
  model.pushStackElement()
  return true
}
