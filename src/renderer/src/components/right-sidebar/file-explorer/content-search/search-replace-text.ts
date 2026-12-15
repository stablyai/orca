import { escapeRegex } from '../../../../../../shared/text/regex-escaping'
import type { SearchMatch } from '../../../../../../shared/file-search/code-search-types'
import { assertBoundedReplacePattern, translateRipgrepPattern } from './ripgrep-regex-compat'

export type SearchReplaceQuery = {
  query: string
  caseSensitive: boolean
  wholeWord: boolean
  useRegex: boolean
}

type CaseOp = 'u' | 'l' | 'U' | 'L'

type ReplacePiece =
  | { kind: 'text'; value: string; caseOps: CaseOp[] }
  | { kind: 'group'; index: number; caseOps: CaseOp[] }

export type CompiledSearchReplace = {
  regex: RegExp
  pieces: ReplacePiece[]
  preserveCase: boolean
}

export type SearchReplaceTarget = {
  line: number
  column: number
  matchLength: number
  /** Search-time text for this match; null when the result line clipped it beyond validation. */
  text?: string | null
  /** Replacement the preview showed; null when the match text was clipped or not previewable. */
  replacement?: string | null
}

/** Whether the replacement references capture groups (other than the whole match). */
export function replacementUsesCaptures(compiled: CompiledSearchReplace): boolean {
  return compiled.pieces.some((piece) => piece.kind === 'group' && piece.index > 0)
}

/** Search-time preview for a result match, or null when cropped context makes it unverifiable. */
export function previewSearchMatchReplacement(
  compiled: CompiledSearchReplace,
  match: SearchMatch
): string | null {
  const displayLength = match.displayMatchLength
  const clipped = displayLength !== undefined && displayLength < match.matchLength
  const cropped = match.displayColumn !== undefined || displayLength !== undefined
  // Why: a cropped snippet can change word-boundary/context-dependent capture selection.
  if (clipped || (cropped && replacementUsesCaptures(compiled))) {
    return null
  }
  return previewLineReplacement(
    compiled,
    match.lineContent,
    match.displayColumn ?? match.column,
    displayLength ?? match.matchLength
  )
}

/** The target along with the text and replacement the search-time preview showed. */
export function searchMatchTarget(
  match: SearchMatch,
  compiled: CompiledSearchReplace
): SearchReplaceTarget {
  const displayLength = match.displayMatchLength
  const column = match.displayColumn ?? match.column
  const length = displayLength ?? match.matchLength
  const clipped = displayLength !== undefined && displayLength < match.matchLength
  return {
    line: match.line,
    column: match.column,
    matchLength: match.matchLength,
    text: clipped ? null : match.lineContent.slice(column - 1, column - 1 + length),
    replacement: previewSearchMatchReplacement(compiled, match)
  }
}

// Why: ripgrep's word chars are Unicode \w; plain \w is the fallback when the pattern rejects the u flag.
const UNICODE_WORD_CHAR = '[\\p{L}\\p{N}\\p{M}_]'

function compileRegex(query: SearchReplaceQuery): RegExp {
  if (query.useRegex) {
    assertBoundedReplacePattern(query.query)
  }
  const source = query.useRegex ? translateRipgrepPattern(query.query) : escapeRegex(query.query)
  const flags = query.caseSensitive ? 'g' : 'gi'
  const wordChar = UNICODE_WORD_CHAR
  const wrapped = query.wholeWord ? `(?<!${wordChar})(?:${source})(?!${wordChar})` : source
  // Why: the translated pattern uses Unicode properties, so silently retrying without `u` would
  // treat them as literals; reject instead of matching different text.
  return new RegExp(wrapped, `${flags}u`)
}

/** Parses VS Code-style replace strings: `$n`, `$&`, `$$`, and in regex mode `\n`, `\t`, `\\`, `\u`, `\l`, `\U`, `\L`. */
export function parseReplacePattern(replaceText: string, useRegex: boolean): ReplacePiece[] {
  if (!useRegex) {
    return [{ kind: 'text', value: replaceText, caseOps: [] }]
  }
  const pieces: ReplacePiece[] = []
  let text = ''
  let pendingOps: CaseOp[] = []
  const flushText = (): void => {
    if (text) {
      pieces.push({ kind: 'text', value: text, caseOps: pendingOps })
      pendingOps = []
      text = ''
    }
  }
  for (let i = 0; i < replaceText.length; i++) {
    const ch = replaceText[i]
    const next = replaceText[i + 1]
    if (ch === '\\' && next !== undefined) {
      if (next === 'n' || next === 't' || next === '\\') {
        text += next === 'n' ? '\n' : next === 't' ? '\t' : '\\'
        i++
        continue
      }
      if (next === 'u' || next === 'l' || next === 'U' || next === 'L') {
        flushText()
        pendingOps.push(next)
        i++
        continue
      }
    }
    if (ch === '$' && next !== undefined) {
      if (next === '$') {
        text += '$'
        i++
        continue
      }
      if (next === '&') {
        flushText()
        pieces.push({ kind: 'group', index: 0, caseOps: pendingOps })
        pendingOps = []
        i++
        continue
      }
      const digits = /^\d{1,2}/.exec(replaceText.slice(i + 1))?.[0]
      if (digits) {
        flushText()
        pieces.push({ kind: 'group', index: Number(digits), caseOps: pendingOps })
        pendingOps = []
        i += digits.length
        continue
      }
    }
    text += ch
  }
  flushText()
  return pieces
}

function applyCaseOps(value: string, ops: readonly CaseOp[]): string {
  let result = value
  for (const op of ops) {
    if (op === 'U') {
      result = result.toUpperCase()
    } else if (op === 'L') {
      result = result.toLowerCase()
    } else if (result) {
      const head = String.fromCodePoint(result.codePointAt(0) ?? 0)
      const first = op === 'u' ? head.toUpperCase() : head.toLowerCase()
      result = first + result.slice(head.length)
    }
  }
  return result
}

function preserveSegmentCase(matched: string, replacement: string): string {
  if (!matched || !replacement) {
    return replacement
  }
  if (matched.toUpperCase() === matched && matched.toLowerCase() !== matched) {
    return replacement.toUpperCase()
  }
  if (matched.toLowerCase() === matched) {
    return replacement.toLowerCase()
  }
  // Why: code-point heads keep `\u`/`\l` working for astral cased scripts (e.g. Deseret).
  const matchedHead = String.fromCodePoint(matched.codePointAt(0) ?? 0)
  const replacementHead = String.fromCodePoint(replacement.codePointAt(0) ?? 0)
  if (matchedHead.toUpperCase() === matchedHead && matchedHead.toLowerCase() !== matchedHead) {
    return replacementHead.toUpperCase() + replacement.slice(replacementHead.length)
  }
  return replacementHead.toLowerCase() + replacement.slice(replacementHead.length)
}

/** Mirrors VS Code's Preserve Case: match casing, per `-`/`_` segment when both sides split alike. */
export function buildCasePreservedReplacement(matched: string, replacement: string): string {
  for (const separator of ['-', '_']) {
    const other = separator === '-' ? '_' : '-'
    const matchedParts = matched.split(separator)
    const replacementParts = replacement.split(separator)
    if (
      matchedParts.length > 1 &&
      matchedParts.length === replacementParts.length &&
      !(matched.includes(other) && replacement.includes(other))
    ) {
      return replacementParts
        .map((part, index) => preserveSegmentCase(matchedParts[index], part))
        .join(separator)
    }
  }
  return preserveSegmentCase(matched, replacement)
}

export function compileSearchReplace(
  query: SearchReplaceQuery,
  replaceText: string,
  preserveCase: boolean
): CompiledSearchReplace {
  return {
    regex: compileRegex(query),
    pieces: parseReplacePattern(replaceText, query.useRegex),
    preserveCase
  }
}

export function buildMatchReplacement(
  compiled: CompiledSearchReplace,
  match: RegExpExecArray
): string {
  const replacement = compiled.pieces
    .map((piece) =>
      applyCaseOps(piece.kind === 'text' ? piece.value : (match[piece.index] ?? ''), piece.caseOps)
    )
    .join('')
  return compiled.preserveCase ? buildCasePreservedReplacement(match[0], replacement) : replacement
}

function* lineMatches(regex: RegExp, line: string): Generator<RegExpExecArray> {
  regex.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = regex.exec(line)) !== null) {
    yield match
    if (match[0] === '') {
      regex.lastIndex += regex.unicode && (line.codePointAt(match.index) ?? 0) > 0xffff ? 2 : 1
    }
  }
}

const stickyRegexes = new WeakMap<RegExp, RegExp>()

/** Match exactly at an offset; restarting a global scan from a cropped snippet can shift overlaps. */
function stickyRegex(regex: RegExp): RegExp {
  let sticky = stickyRegexes.get(regex)
  if (!sticky) {
    sticky = new RegExp(regex.source, `${regex.flags.replace('g', '')}y`)
    stickyRegexes.set(regex, sticky)
  }
  return sticky
}

/**
 * Replaces only the JS matches that sit exactly where the search reported one, so a regex
 * dialect gap or an edit since the search can never change text the user did not preview.
 */
export function replaceInText(
  content: string,
  compiled: CompiledSearchReplace,
  targets: readonly SearchReplaceTarget[]
): { content: string; count: number } {
  const targetsByLine = new Map<number, Map<string, SearchReplaceTarget>>()
  let expected = 0
  for (const target of targets) {
    const key = `${target.column}:${target.matchLength}`
    const lineTargets = targetsByLine.get(target.line) ?? new Map<string, SearchReplaceTarget>()
    targetsByLine.set(target.line, lineTargets)
    if (!lineTargets.has(key)) {
      lineTargets.set(key, target)
      expected++
    }
  }
  const lines = content.split('\n')
  // Why: inserted newlines follow the file, not the line's own terminator (the last line has none).
  const fileEol = content.includes('\r\n') ? '\r\n' : '\n'
  let count = 0
  for (const [lineNumber, targetsOnLine] of targetsByLine) {
    const raw = lines[lineNumber - 1]
    if (raw === undefined) {
      continue
    }
    // Why: keep CRLF intact; matching the bare line stops `$` or `\s` from eating the `\r`.
    const eol = raw.endsWith('\r') ? '\r' : ''
    const line = eol ? raw.slice(0, -1) : raw
    let next = ''
    let cursor = 0
    let replaced = false
    for (const match of lineMatches(compiled.regex, line)) {
      const key = `${match.index + 1}:${match[0].length}`
      const target = targetsOnLine.get(key)
      if (!target) {
        continue
      }
      // Why: a null target was clipped or not previewable at search time, so it cannot be verified.
      if (target.text === null || target.replacement === null) {
        continue
      }
      if (target.text !== undefined && match[0] !== target.text) {
        continue
      }
      const replacement = buildMatchReplacement(compiled, match)
      // Why: a different capture selection can keep position/text but change the replacement.
      if (target.replacement !== undefined && replacement !== target.replacement) {
        continue
      }
      targetsOnLine.delete(key)
      next += line.slice(cursor, match.index)
      next += replacement.replace(/\r?\n/g, fileEol)
      cursor = match.index + match[0].length
      replaced = true
      count++
    }
    if (replaced) {
      lines[lineNumber - 1] = next + line.slice(cursor) + eol
    }
  }
  // Why: replacing only some reported matches would report the file as wholly replaced.
  if (count !== expected) {
    return { content, count: 0 }
  }
  return { content: count > 0 ? lines.join('\n') : content, count }
}

/** Replacement for the match at `column` (1-based), or null if JS sees a different match there. */
export function previewLineReplacement(
  compiled: CompiledSearchReplace,
  lineContent: string,
  column: number,
  matchLength: number
): string | null {
  const line = lineContent.replace(/\r$/, '')
  const regex = stickyRegex(compiled.regex)
  regex.lastIndex = column - 1
  const match = regex.exec(line)
  if (!match || match.index !== column - 1 || match[0].length !== matchLength) {
    return null
  }
  return buildMatchReplacement(compiled, match)
}
