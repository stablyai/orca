import type { editor } from 'monaco-editor'
import type { EditorLineEnding } from '../../../../../../shared/editor/saving/editor-end-of-line'

/** The ending a fresh load of `content` gets: CRLF when more than half of its breaks hold a CR. */
function dominantLineEnding(content: string): EditorLineEnding | null {
  let breaks = 0
  let withCr = 0
  for (let i = 0; i < content.length; i++) {
    const code = content.charCodeAt(i)
    if (code === 13 /* \r */) {
      breaks++
      withCr++
      if (content.charCodeAt(i + 1) === 10 /* \n */) {
        i++
      }
    } else if (code === 10) {
      breaks++
    }
  }
  return breaks === 0 ? null : withCr > breaks / 2 ? '\r\n' : '\n'
}

export type LineEndingSyncOptions = {
  /** The text is the file as it is on disk, so a model with lines takes its ending as well. */
  adoptLineEnding?: boolean
}

/**
 * A model without line breaks takes the ending of the first break in incoming text, as a fresh
 * load would. A model with lines takes the ending of disk text only, where it is the file's, by
 * the rule a fresh load applies to a whole file. Returns whether the model's text changed with it.
 */
export function adoptIncomingLineEnding(
  model: editor.ITextModel,
  content: string,
  { adoptLineEnding = false }: LineEndingSyncOptions
): boolean {
  const hasLines = model.getLineCount() > 1
  if (hasLines && !adoptLineEnding) {
    return false
  }
  if (model.getEOL() === '\n' && !content.includes('\r')) {
    return false
  }
  const firstBreak = content.search(/\r\n|\n|\r/)
  const eol = hasLines
    ? dominantLineEnding(content)
    : firstBreak === -1
      ? null
      : content.startsWith('\r\n', firstBreak)
        ? '\r\n'
        : '\n'
  if (!eol || model.getEOL() === eol) {
    return false
  }
  // Literal EndOfLineSequence values (LF = 0, CRLF = 1) keep this free of the Monaco runtime.
  const sequence = eol === '\r\n' ? 1 : 0
  if (hasLines) {
    // Why: undo entries hold offsets in the old ending. A bare setEOL strands them, so Undo would
    // edit the wrong text; as its own step, Undo restores the old ending before they apply.
    model.pushStackElement()
    model.pushEOL(sequence)
    model.pushStackElement()
  } else {
    model.setEOL(sequence)
  }
  return true
}
