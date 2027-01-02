/** Drops fenced code, HTML comments and inline code from Read Aloud speech text. */

import {
  collectBacktickRuns,
  htmlTagEnd,
  isClosingFence,
  nextBlockBoundary,
  openingFence,
  splitQuotePrefix
} from './native-chat-read-aloud-blocks'

const ESCAPABLE_PUNCTUATION = /[!-/:-@[-`{-~]/

/**
 * Drop fenced code blocks and HTML comments and swap inline code spans for private-use
 * placeholders, in one left-to-right pass so whichever construct starts first wins:
 * - a fence opens only at line start (after blockquote / list container prefixes) and closes at
 *   the same container, on the same character at equal or greater length with nothing but
 *   whitespace after it; when its blockquote or list item ends the fence ends too and that line
 *   is read as prose again; an unclosed fence runs to the end;
 * - `<!--` outside code swallows everything through `-->` (or to the end when unclosed), and
 *   fences or backticks inside it are ignored;
 * - inside inline code, comment and fence syntax stay literal; a backtick run pairs with the
 *   next unconsumed run of equal length in the same Markdown block, paired lazily as the scan
 *   reaches each opener so runs skipped inside fences never consume runs outside them.
 */
export function stripCodeAndComments(text: string, stash: string[]): string {
  const { runs, byLength } = collectBacktickRuns(text)
  const nextBoundary = nextBlockBoundary(text)
  const consumed: boolean[] = runs.map(() => false)
  // Identical code spans share one placeholder so reference labels containing code still match.
  const stashedCode = new Map<string, number>()
  const pointerByLength = new Map<number, number>()
  let runCursor = 0
  let result = ''
  let index = 0
  let fence: { char: string; length: number; quoteDepth: number; listIndent: number } | null = null
  // Column of the enclosing list item's content while inside a list; -1 outside any list.
  let listIndent = -1
  while (index < text.length) {
    if (fence === null && text[index] === '\n') {
      result += '\n'
      index += 1
      continue
    }
    if (fence === null && (index === 0 || text[index - 1] === '\n')) {
      let lineEnd = text.indexOf('\n', index)
      if (lineEnd === -1) {
        lineEnd = text.length
      }
      let line = text.slice(index, lineEnd)
      if (line.endsWith('\r')) {
        line = line.slice(0, -1)
      }
      const { depth, content: rawContent } = splitQuotePrefix(line)
      let content = rawContent
      if (listIndent >= 0 && content.trim() !== '') {
        let spaces = 0
        while (spaces < content.length && content[spaces] === ' ') {
          spaces += 1
        }
        if (spaces >= listIndent) {
          content = content.slice(listIndent)
        } else {
          listIndent = -1
        }
      }
      if (content.trim() !== '') {
        // A list item marker sets the indentation its continuation lines (and fences) must use.
        const marker = /^ {0,3}(?:[-*+]|\d{1,9}[.)]) +/.exec(content)
        if (marker) {
          listIndent = marker[0].length
          content = content.slice(marker[0].length)
        }
      }
      const open = openingFence(content)
      if (open) {
        fence = { ...open, quoteDepth: depth, listIndent }
        // Removing a fence must not join the blocks around it: keep a blank-line separator so
        // later inline parsing still sees them as separate blocks.
        if (result.length > 0 && !result.endsWith('\n\n')) {
          result += '\n'
        }
        index = lineEnd < text.length ? lineEnd + 1 : text.length
        continue
      }
    }
    if (fence !== null) {
      let lineEnd = text.indexOf('\n', index)
      if (lineEnd === -1) {
        lineEnd = text.length
      }
      let line = text.slice(index, lineEnd)
      if (line.endsWith('\r')) {
        line = line.slice(0, -1)
      }
      const next = lineEnd < text.length ? lineEnd + 1 : text.length
      const { depth, content } = splitQuotePrefix(line)
      if (depth < fence.quoteDepth) {
        fence = null
        listIndent = -1
        continue
      }
      if (depth > fence.quoteDepth) {
        index = next
        continue
      }
      if (fence.listIndent >= 0) {
        if (content.trim() === '') {
          index = next
          continue
        }
        let spaces = 0
        while (spaces < content.length && (content[spaces] === ' ' || content[spaces] === '\t')) {
          spaces += 1
        }
        if (spaces < fence.listIndent) {
          // The list item ended, so the fence ends with it and this line is prose again.
          fence = null
          listIndent = -1
          continue
        }
        // Strip only the list item's own indentation so `isClosingFence` still enforces the
        // three-space limit: six spaces in a two-space item are code content, not a close.
        if (isClosingFence(content.slice(fence.listIndent), fence.char, fence.length)) {
          fence = null
        }
        index = next
        continue
      }
      if (isClosingFence(content, fence.char, fence.length)) {
        fence = null
      }
      index = next
      continue
    }
    const char = text[index]
    if (char === '<' && text.startsWith('<!--', index)) {
      const end = text.indexOf('-->', index + 4)
      if (end === -1) {
        return result
      }
      // A comment opening a line (up to three spaces indent) is an HTML block and ends the
      // paragraph; replacing it with a blank-line separator keeps the blocks apart. Inline
      // comments collapse to a space.
      // Look back at most four characters (O(1) per comment): a comment opens a block only
      // when at most three spaces separate it from the line start.
      let indent = 0
      while (indent < 4 && index - 1 - indent >= 0 && text[index - 1 - indent] === ' ') {
        indent += 1
      }
      const before = index - 1 - indent
      if (indent <= 3 && (before < 0 || text[before] === '\n')) {
        if (result.length > 0 && !result.endsWith('\n\n')) {
          result += '\n'
        }
      } else {
        result += ' '
      }
      index = end + 3
      continue
    }
    if (char === '<') {
      // A complete HTML tag is copied verbatim: backticks inside attributes are not code
      // delimiters (`<span title="`">`), while HTML inside a genuine code span was already
      // swallowed by the code-span jump above.
      const tagEnd = htmlTagEnd(text, index, text.length)
      if (tagEnd !== -1) {
        result += text.slice(index, tagEnd)
        index = tagEnd
        continue
      }
    }
    if (char === '\\') {
      // Outside code, a backslash escapes ASCII punctuation: an escaped backtick is literal text,
      // never a code-span opener. Inside code spans backslashes stay literal (we jump over them).
      const escapedChar = text[index + 1]
      if (escapedChar !== undefined && ESCAPABLE_PUNCTUATION.test(escapedChar)) {
        result += text.slice(index, index + 2)
        index += 2
      } else {
        result += '\\'
        index += 1
      }
      continue
    }
    if (char === '`') {
      while (runCursor < runs.length && runs[runCursor].start + runs[runCursor].length <= index) {
        runCursor += 1
      }
      const run = runCursor < runs.length ? runs[runCursor] : null
      if (run !== null && run.start <= index && !consumed[runCursor]) {
        const runIndex = runCursor
        // Leading backticks of this run may have been consumed as escaped literals, so the
        // effective opener is only the tail of the raw run.
        const length = run.start + run.length - index
        const candidates = byLength.get(length) ?? []
        let pointer = pointerByLength.get(length) ?? 0
        while (
          pointer < candidates.length &&
          (candidates[pointer] <= runIndex || consumed[candidates[pointer]])
        ) {
          pointer += 1
        }
        pointerByLength.set(length, pointer)
        // A code span cannot cross into another Markdown block (blank line, fence, heading, ...).
        const openerEnd = index + length
        const blockEnd = nextBoundary[openerEnd < text.length ? openerEnd : text.length]
        if (pointer < candidates.length && runs[candidates[pointer]].start < blockEnd) {
          const closeIndex = candidates[pointer]
          consumed[runIndex] = true
          consumed[closeIndex] = true
          const close = runs[closeIndex]
          // CommonMark code-span normalization: line endings become spaces, then one space is
          // stripped from each end only when both ends are spaces and the content is not all
          // spaces; a one-sided space is significant (`Use` command` now`).
          let code = text.slice(index + length, close.start).replace(/\n/g, ' ')
          if (
            code.length >= 2 &&
            code.startsWith(' ') &&
            code.endsWith(' ') &&
            code.trim() !== ''
          ) {
            code = code.slice(1, -1)
          }
          let placeholder = stashedCode.get(code)
          if (placeholder === undefined) {
            placeholder = stash.length
            stash.push(code)
            stashedCode.set(code, placeholder)
          }
          result += `\uE000${placeholder}\uE001`
          index = close.start + close.length
          continue
        }
      }
      let runEnd = index
      while (text[runEnd] === '`') {
        runEnd += 1
      }
      result += text.slice(index, runEnd)
      index = runEnd
      continue
    }
    let next = index + 1
    while (next < text.length) {
      const current = text[next]
      // Stop at every construct the main loop handles specially: code spans, escapes, line
      // starts, comments and HTML tags.
      if (current === '`' || current === '\\' || current === '\n' || current === '<') {
        break
      }
      next += 1
    }
    result += text.slice(index, next)
    index = next
  }
  return result
}
