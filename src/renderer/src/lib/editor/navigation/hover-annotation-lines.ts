import { stripNonCode } from './hover-signature-parens'
import type { LanguageFamilyId } from './language-grammar-registry'

// OpenAPI and JPA annotations run to dozens of lines; these only bound the walk.
const MAX_ANNOTATION_LINES = 80
// Stripping strings is quadratic on one long line of unclosed quotes.
const MAX_ANNOTATION_CHARS = 5000

const ANNOTATION_LINE = /^\s*(?:@[\w.]+|#\[)/
// Covers type arguments (`@Input<Order>()`) and chained calls (`@app.route("/").get`).
const ANNOTATION_NAME = /^(?:[@.][\w.$]+(?:<[^()]*>)?|#(?=\[))\s*/
const END_MARKER = '\0'

/** Start of the topmost annotation, decorator or attribute line above `declarationStart`, or `declarationStart` itself. */
export function annotationsStart(
  sourceText: string,
  declarationStart: number,
  family: LanguageFamilyId
): number {
  let pos = declarationStart
  while (pos > 0) {
    const start = annotationStart(sourceText, pos, family)
    if (start === null) {
      break
    }
    pos = start
  }
  return pos
}

/** Start of the line above the one that starts at `pos`. */
export function previousLineStart(sourceText: string, pos: number): number {
  return pos > 1 ? sourceText.lastIndexOf('\n', pos - 2) + 1 : 0
}

/** The line that opens the annotations closed just above `end`; null when that line closes none. */
function annotationStart(sourceText: string, end: number, family: LanguageFamilyId): number | null {
  const opener = family === 'csharp' ? /^\s*\[/ : ANNOTATION_LINE
  let start = previousLineStart(sourceText, end)
  let lineEnd = end - 1
  const lastLine = sourceText.slice(start, lineEnd)
  // Only a closing bracket can end an annotation opened further up.
  const maxLines = /[)\]]/.test(lastLine) ? MAX_ANNOTATION_LINES : 1
  for (let lines = 0; lines < maxLines && end - start <= MAX_ANNOTATION_CHARS; lines += 1) {
    if (
      opener.test(sourceText.slice(start, lineEnd)) &&
      isOnlyAnnotations(sourceText.slice(start, end - 1), family)
    ) {
      return start
    }
    if (start === 0) {
      break
    }
    lineEnd = start - 1
    start = previousLineStart(sourceText, start)
  }
  return null
}

/** Rejects `@observable total = sum(...)`, whose closing paren belongs to a declaration. */
function isOnlyAnnotations(text: string, family: LanguageFamilyId): boolean {
  // An unclosed string swallows the marker: the text then began inside that string.
  const code = stripNonCode(`${text}\n${END_MARKER}`, family)
  if (!code.endsWith(END_MARKER)) {
    return false
  }
  let rest = code.slice(0, -END_MARKER.length).trim()
  while (rest) {
    const name = ANNOTATION_NAME.exec(rest)?.[0] ?? ''
    rest = rest.slice(name.length)
    if (/^[([]/.test(rest)) {
      const length = bracketGroupLength(rest)
      if (length === null) {
        return false
      }
      rest = rest.slice(length).trimStart()
    } else if (!name) {
      return false
    }
  }
  return true
}

function bracketGroupLength(code: string): number | null {
  let open = 0
  for (const { 0: bracket, index } of code.matchAll(/[()[\]{}]/g)) {
    open += '([{'.includes(bracket) ? 1 : -1
    if (open === 0) {
      return index + 1
    }
  }
  return null
}
