import type { Options as RemarkFrontMatterOptions } from 'remark-frontmatter'
import type { EditorLineEnding } from '../../../../../../shared/editor/saving/editor-end-of-line'
import {
  splitByteOrderMark,
  withByteOrderMarkOf
} from '../../../../../../shared/text/byte-order-mark'
import { detectDominantEol, restoreEol, toLf } from './markdown-line-endings'

const FRONTMATTER_RE = /^\uFEFF?(---|\+\+\+)[ \t]*\r?\n(?:[\s\S]*?\r?\n)??\1[ \t]*(?:\r?\n|$)/
// Parsers must accept the same --- (YAML) and +++ (TOML) blocks as FRONTMATTER_RE.
export const MARKDOWN_FRONT_MATTER_FORMATS: RemarkFrontMatterOptions = ['yaml', 'toml']

export type FrontMatter = {
  /** Raw front matter including delimiters and any trailing newline. */
  raw: string
  body: string
}

export function extractFrontMatter(content: string): FrontMatter | null {
  const match = content.match(FRONTMATTER_RE)
  if (!match) {
    return null
  }

  const raw = match[0]
  const body = content.slice(raw.length)

  return { raw, body }
}

// The rich editor picks its line ending from the body alone, so a CRLF front matter doc is edited in LF and rejoined with CRLF.
export function frontMatterRichEditing(frontMatter: FrontMatter): {
  body: string
  join: (body: string) => string
} {
  const { raw, body: sourceBody } = frontMatter
  const crlfDocument =
    frontMatterLineEnding(raw) === '\r\n' &&
    (!sourceBody.includes('\n') || detectDominantEol(sourceBody) === '\r\n')
  if (!crlfDocument) {
    return { body: sourceBody, join: (body) => prependFrontMatter(raw, body) }
  }
  const editorBody = toLf(sourceBody)
  return {
    body: editorBody,
    // Why: an unedited save must keep stray bare LFs of a mostly CRLF body as they are on disk.
    join: (body) =>
      body === editorBody
        ? `${raw}${sourceBody}`
        : prependFrontMatter(raw, restoreEol(toLf(body), '\r\n'))
  }
}

/** The rich editor would hold a leading BOM as text, so it edits the text after it and commits put it back. */
export function byteOrderMarkRichEditing(
  content: string
): { body: string; join: (body: string) => string } | null {
  const { bom, text } = splitByteOrderMark(content)
  return bom ? { body: text, join: (body) => withByteOrderMarkOf(content, body) } : null
}

function prependFrontMatter(raw: string, body: string): string {
  // Preserve raw block spacing; separate a body only when the delimiter lacks a newline, so saves never add one at EOF.
  const normalizedRaw = !body || raw.endsWith('\n') ? raw : `${raw}${frontMatterLineEnding(raw)}`
  return `${normalizedRaw}${body}`
}

function frontMatterLineEnding(raw: string): EditorLineEnding {
  return /^[^\n]*\r\n/.test(raw) ? '\r\n' : '\n'
}

export function markdownFrontMatterInner(frontMatter: FrontMatter | null): string {
  return (
    frontMatter?.raw
      .replace(/^\uFEFF?(?:---|\+\+\+)[ \t]*\r?\n/, '')
      .replace(/(?:^|\r?\n)(?:---|\+\+\+)[ \t]*(?:\r?\n)?$/, '')
      .trim() ?? ''
  )
}
