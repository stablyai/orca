// Unwraps unopenable `file://` links before Feishu/Lark Card JSON 2.0 renders them as dead links.
import { createMarkdownCodeSpanScanner } from '../../shared/markdown/markdown-code-span-scanner'
import type { MarkdownCodeSpanScanner } from '../../shared/markdown/markdown-code-span-runs'
import { getMarkdownFenceRanges } from '../../shared/markdown/markdown-fence-scanner'

const HAS_FILE_SCHEME_RE = /file:/i
const FILE_SCHEME_PREFIX_RE = /^file:/i
const FILE_AUTOLINK_RE = /<file:\/\/[^<>\s]+>/iy
const MAX_LINK_LABEL_CHARS = 1024

function fileLinkBasename(uri: string): string {
  const clean =
    uri
      .replace(/^<|>$/g, '')
      .split(/[?#]/, 1)[0]
      ?.replace(/[\\/]+$/, '') ?? ''
  const raw = clean.split(/[\\/]+/).findLast(Boolean) ?? ''
  if (!raw || FILE_SCHEME_PREFIX_RE.test(raw)) {
    return 'file'
  }
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

function skipHorizontalSpace(text: string, pos: number): number {
  let i = pos
  while (i < text.length && (text[i] === ' ' || text[i] === '\t')) {
    i += 1
  }
  return i
}

function skipOptionalLinkTitle(text: string, pos: number): number {
  const start = skipHorizontalSpace(text, pos)
  const quote = text[start]
  if (quote !== '"' && quote !== "'" && quote !== '(') {
    return start
  }
  const closeQuote = quote === '(' ? ')' : quote
  for (let i = start + 1; i < text.length; i += 1) {
    const ch = text[i]
    if (ch === '\n' || ch === '\r') {
      return -1
    }
    if (ch === '\\' && i + 1 < text.length) {
      i += 1
      continue
    }
    if (ch === closeQuote) {
      return skipHorizontalSpace(text, i + 1)
    }
  }
  return -1
}

function parseFileLinkDestination(
  text: string,
  openParen: number
): { destination: string; closeParen: number } | null {
  const start = skipHorizontalSpace(text, openParen + 1)
  if (text[start] === '<') {
    if (!FILE_SCHEME_PREFIX_RE.test(text.slice(start + 1, start + 6))) {
      return null
    }
    for (let i = start + 1; i < text.length; i += 1) {
      const ch = text[i]
      if (ch === '\n' || ch === '\r' || ch === '<') {
        return null
      }
      if (ch === '\\' && i + 1 < text.length) {
        i += 1
        continue
      }
      if (ch === '>') {
        const after = skipOptionalLinkTitle(text, i + 1)
        if (after >= 0 && text[after] === ')') {
          return { destination: text.slice(start + 1, i), closeParen: after }
        }
        return null
      }
    }
    return null
  }
  if (!FILE_SCHEME_PREFIX_RE.test(text.slice(start, start + 5))) {
    return null
  }
  let parenDepth = 0
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]
    if (ch === '\n' || ch === '\r') {
      return null
    }
    if (ch === '\\' && i + 1 < text.length) {
      i += 1
      continue
    }
    if (ch === '(') {
      parenDepth += 1
      continue
    }
    if (ch === ')') {
      if (parenDepth === 0) {
        return { destination: text.slice(start, i), closeParen: i }
      }
      parenDepth -= 1
      continue
    }
    if (ch === ' ' || ch === '\t') {
      if (parenDepth !== 0) {
        return null
      }
      const after = skipOptionalLinkTitle(text, i)
      return after >= 0 && text[after] === ')'
        ? { destination: text.slice(start, i), closeParen: after }
        : null
    }
  }
  return null
}

function findClosingBracket(
  text: string,
  openBracket: number,
  codeSpans: MarkdownCodeSpanScanner,
  fenceEnd: number
): number {
  const limit = Math.min(fenceEnd, openBracket + MAX_LINK_LABEL_CHARS)
  let depth = 1
  for (let i = openBracket + 1; i < limit;) {
    const ch = text[i]
    if (ch === '`') {
      const spanEnd = codeSpans.findSpanEnd(i)
      if (spanEnd !== null && spanEnd <= limit) {
        i = spanEnd
        continue
      }
    }
    if (ch === '\\' && i + 1 < limit) {
      i += 2
      continue
    }
    if (ch === '\n' && (text[i + 1] === '\n' || (text[i + 1] === '\r' && text[i + 2] === '\n'))) {
      return -1
    }
    if (ch === '[') {
      depth += 1
    } else if (ch === ']') {
      depth -= 1
      if (depth === 0) {
        return i
      }
    }
    i += 1
  }
  return -1
}

/** Replaces unopenable `file://` markdown links with plain labels/filenames outside code blocks. */
export function sanitizeLarkCardMarkdown(markdown: string): string {
  if (!HAS_FILE_SCHEME_RE.test(markdown)) {
    return markdown
  }
  const fenceRanges = getMarkdownFenceRanges(markdown)
  const codeSpans = createMarkdownCodeSpanScanner(markdown)
  const parts: string[] = []
  let copied = 0
  let fenceIdx = 0
  let i = 0

  while (i < markdown.length) {
    while (fenceIdx < fenceRanges.length && i >= fenceRanges[fenceIdx]![1]) {
      fenceIdx += 1
    }
    const nextFence = fenceRanges[fenceIdx]
    if (nextFence && i >= nextFence[0]) {
      i = nextFence[1]
      continue
    }
    const segmentEnd = nextFence ? nextFence[0] : markdown.length
    const ch = markdown[i]

    if (ch === '`') {
      const spanEnd = codeSpans.findSpanEnd(i)
      if (spanEnd !== null) {
        i = spanEnd
        continue
      }
      while (i < segmentEnd && markdown[i] === '`') {
        i += 1
      }
      continue
    }
    if (ch === '\\' && i + 1 < segmentEnd) {
      i += 2
      continue
    }
    if (ch === '<') {
      FILE_AUTOLINK_RE.lastIndex = i
      const autoMatch = FILE_AUTOLINK_RE.exec(markdown)
      if (autoMatch && autoMatch.index + autoMatch[0].length <= segmentEnd) {
        parts.push(markdown.slice(copied, i), fileLinkBasename(autoMatch[0]))
        i += autoMatch[0].length
        copied = i
        continue
      }
    }
    if (ch === '[' || (ch === '!' && markdown[i + 1] === '[')) {
      const openBracket = ch === '!' ? i + 1 : i
      const closeBracket = findClosingBracket(markdown, openBracket, codeSpans, segmentEnd)
      if (closeBracket !== -1 && markdown[closeBracket + 1] === '(') {
        const parsed = parseFileLinkDestination(markdown, closeBracket + 1)
        if (parsed && parsed.closeParen < segmentEnd) {
          const label = markdown.slice(openBracket + 1, closeBracket)
          const trimmed = label.trim()
          const replacement =
            !trimmed || FILE_SCHEME_PREFIX_RE.test(trimmed)
              ? fileLinkBasename(parsed.destination)
              : label
          parts.push(markdown.slice(copied, i), replacement)
          i = parsed.closeParen + 1
          copied = i
          continue
        }
      }
      i = openBracket + 1
      continue
    }
    i += 1
  }

  return copied === 0 ? markdown : parts.join('') + markdown.slice(copied)
}
