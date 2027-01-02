import { stripNonCode } from './hover-signature-parens'
import type { LanguageFamilyId } from './language-grammar-registry'

// OpenAPI and JPA annotations run to dozens of lines; these only bound the walk.
const MAX_ANNOTATION_LINES = 80
// Stripping strings can be quadratic, so one walk may strip a single 5000-character text or several shorter ones.
const STRIPPING_BUDGET = 5000 ** 2

const ANNOTATION_LINE = /^\s*(?:@[\w.]+|#\[)/
const CPP_ANNOTATION_LINE = /^\s*(?:\[\[|template\b)/
const CPP_TEMPLATE_PREFIX = /^template\s*(?=<(?![<=]))/
// Covers type arguments (`@Input<Order>()`, `@Input<() => void>()`) and chained calls (`@app.route("/").get`).
const ANNOTATION_NAME = /^(?:[@.][\w.$]+(?:<[^()]*>|<.*?>(?=\())?|#(?=\[))\s*/
const END_MARKER = '\0'
const ENDS_ON_CODE_LINE = /\S[^\S\n]*\n\0$/

type AnnotationWalk = {
  readonly family: LanguageFamilyId
  readonly declarationIndent: number
  strippingBudget: number
}

/** Start of the topmost annotation, decorator or attribute line above `declarationStart`, or `declarationStart` itself. */
export function annotationsStart(
  sourceText: string,
  declarationStart: number,
  family: LanguageFamilyId
): number {
  const walk: AnnotationWalk = {
    family,
    declarationIndent: sourceText.slice(declarationStart).search(/\S/),
    strippingBudget: STRIPPING_BUDGET
  }
  let pos = declarationStart
  while (pos > 0) {
    const start = annotationStart(sourceText, pos, walk)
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
function annotationStart(sourceText: string, end: number, walk: AnnotationWalk): number | null {
  const opener =
    walk.family === 'csharp'
      ? /^\s*\[/
      : walk.family === 'cpp'
        ? CPP_ANNOTATION_LINE
        : ANNOTATION_LINE
  let start = previousLineStart(sourceText, end)
  let lineEnd = end - 1
  const lastLine = sourceText.slice(start, lineEnd)
  // Only a closing bracket can end an annotation opened further up.
  const maxLines = (walk.family === 'cpp' ? /[\]>]/ : /[)\]]/).test(lastLine)
    ? MAX_ANNOTATION_LINES
    : 1
  for (let lines = 0; lines < maxLines; lines += 1) {
    const line = sourceText.slice(start, lineEnd)
    // A deeper line is nested in the annotation, like `@Index` in `@Table`.
    if (opener.test(line) && (lines === 0 || line.search(/\S/) <= walk.declarationIndent)) {
      walk.strippingBudget -= (end - start) ** 2
      if (walk.strippingBudget < 0) {
        return null
      }
      if (isOnlyAnnotations(sourceText.slice(start, end - 1), walk.family)) {
        return start
      }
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
  // An unclosed string swallows the marker; a comment on the last line is the doc comment itself.
  const code = stripNonCode(`${text}\n${END_MARKER}`, family)
  if (!ENDS_ON_CODE_LINE.test(code)) {
    return false
  }
  if (family === 'python') {
    return isOnlyPythonDecorators(code.slice(0, -END_MARKER.length))
  }
  let rest = code.slice(0, -END_MARKER.length).trim()
  while (rest) {
    if (family === 'cpp') {
      const length = cppAnnotationLength(rest)
      if (length === null) {
        return false
      }
      rest = rest.slice(length).trimStart()
      continue
    }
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

/** A Python decorator takes any expression (`@a if b else c`) and never shares its line with a declaration. */
function isOnlyPythonDecorators(code: string): boolean {
  let open = 0
  for (const line of code.split('\n')) {
    if (open === 0 && /^\s*[^\s@]/.test(line)) {
      return false
    }
    for (const [bracket] of line.matchAll(/[()[\]{}]/g)) {
      open += '([{'.includes(bracket) ? 1 : -1
      if (open < 0) {
        return false
      }
    }
  }
  return open === 0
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

function cppAnnotationLength(code: string): number | null {
  if (code.startsWith('[[')) {
    return bracketGroupLength(code)
  }
  const template = CPP_TEMPLATE_PREFIX.exec(code)?.[0]
  if (!template) {
    return null
  }
  const angles = angleGroupLength(code.slice(template.length))
  return angles === null ? null : template.length + angles
}

function angleGroupLength(code: string): number | null {
  let angles = 1
  let nested = 0
  for (let i = 1; i < code.length; i += 1) {
    const ch = code[i]
    if (ch === '(' || ch === '[' || ch === '{') {
      nested += 1
    } else if (ch === ')' || ch === ']' || ch === '}') {
      if (nested === 0) {
        return null
      }
      nested -= 1
    } else if (nested === 0) {
      if (ch === ';') {
        return null
      }
      if (code.startsWith('<=>', i)) {
        i += 2
      } else if (
        code.startsWith('<<', i) ||
        code.startsWith('<=', i) ||
        code.startsWith('>=', i) ||
        code.startsWith('->', i)
      ) {
        i += 1
      } else if (ch === '<') {
        angles += 1
      } else if (ch === '>') {
        angles -= 1
        if (angles === 0) {
          return i + 1
        }
      }
    }
  }
  return null
}
