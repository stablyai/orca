// Fenced code block parsing for Telegram formatting; fence lines keep any indentation.

import { BLOCK_LINE, DIVIDER_LINE, isTableDelimiterRow } from './telegram-markdown-blocks'

type FencedCodeBlock = {
  lang: string
  codeLines: string[]
  nextLine: number
  literal?: true
}

type CodeFence = { char: string; length: number; lang: string; indent: number }

const OPENING_FENCE_RE = /^(`{3,}|~{3,})(.*)$/s
const CLOSING_FENCE_RE = /^(`{3,}|~{3,})$/
const FENCE_LANG_RE = /^[a-zA-Z0-9][a-zA-Z0-9_+#.-]*/

function parseOpeningFence(line: string): CodeFence | null {
  const trimmed = line.trimStart()
  const [, run = '', info = ''] = OPENING_FENCE_RE.exec(trimmed) ?? []
  const char = run.charAt(0)
  // A same-length run later on the line closes an inline span (`` ```foo``` ``); other backticks are fence meta.
  if (!run || (char === '`' && (info.match(/`+/g)?.includes(run) ?? false))) {
    return null
  }
  return {
    char,
    length: run.length,
    lang: FENCE_LANG_RE.exec(info.trim())?.[0] ?? '',
    indent: line.search(/[^ ]/)
  }
}

function isClosingFence(line: string, fence: CodeFence): boolean {
  const run = CLOSING_FENCE_RE.exec(line.trim())?.[1]
  return run !== undefined && run.startsWith(fence.char) && run.length >= fence.length
}

// Restore only indentation, never the unredacted source of a connector reply.
export function telegramFenceIndent(text: string, original?: string | null): string {
  if (!original || !text.startsWith('````')) {
    return text
  }
  const indent = /^(?:[ \t]*[\r\n])*( {4,})(?=`{4,})/.exec(original)?.[1]
  return indent ? indent + text : text
}

function canBeLiteralExample(
  lines: readonly string[],
  start: number,
  fence: CodeFence,
  lastLiteralClose?: number
): boolean {
  if (fence.indent < 4 || fence.char !== '`' || fence.length < 4) {
    return false
  }
  let previous = start - 1
  while (previous >= 0 && !lines[previous]?.trim()) {
    previous -= 1
  }
  if (previous < 0 || previous === lastLiteralClose) {
    return true
  }
  if (previous === start - 1) {
    return false
  }
  // A list marker can be several lines above a wrapped instruction. Stop at the
  // same block boundaries as the formatter, before a spaced divider can look like a bullet.
  for (let i = previous; i >= 0; i--) {
    const line = lines[i] ?? ''
    if (
      DIVIDER_LINE.test(line) ||
      parseOpeningFence(line) ||
      (line.includes('|') && isTableDelimiterRow(lines[i - 1] ?? '', line))
    ) {
      break
    }
    if (i === previous && /^(?:\s|#{1,6}\s|\*\*|__)/.test(line)) {
      return false
    }
    if (BLOCK_LINE.test(line)) {
      return !/^\s*(?:[-*+]|\d+[.)])\s/.test(line)
    }
  }
  return true
}

/** Reads the fenced code block opening at lines[start]; an unclosed fence runs to the end. */
export function readFencedCodeBlock(
  lines: readonly string[],
  start: number,
  literalExamples = false,
  lastLiteralClose?: number
): FencedCodeBlock | null {
  const fence = parseOpeningFence(lines[start] ?? '')
  if (!fence) {
    return null
  }
  const fenceIndent = new RegExp(`^ {0,${fence.indent}}`)
  const codeLines: string[] = []
  let i = start + 1
  while (i < lines.length && !isClosingFence(lines[i] ?? '', fence)) {
    codeLines.push((lines[i] ?? '').replace(fenceIndent, ''))
    i += 1
  }
  if (
    literalExamples &&
    i < lines.length &&
    canBeLiteralExample(lines, start, fence, lastLiteralClose) &&
    lines.slice(start + 1, i + 1).every((line) => !line.trim() || line.startsWith('    '))
  ) {
    return {
      lang: '',
      literal: true,
      codeLines: lines.slice(start, i + 1).map((line) => line.slice(4)),
      nextLine: i + 1
    }
  }
  return {
    lang: fence.lang,
    codeLines,
    nextLine: i + 1
  }
}
