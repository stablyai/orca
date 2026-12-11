import type { Options as RemarkFrontMatterOptions } from 'remark-frontmatter'
import type { EditorLineEnding } from '../../../../../../shared/editor/saving/editor-end-of-line'
import { detectDominantEol, restoreEol, toLf } from './markdown-line-endings'

const FRONTMATTER_RE = /^\uFEFF?(---|\+\+\+)[ \t]*\r?\n(?:[\s\S]*?\r?\n)?\1[ \t]*(?:\r?\n|$)/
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

function prependFrontMatter(raw: string, body: string): string {
  // Preserve raw block spacing; separate a body only when the delimiter lacks a newline, so saves never add one at EOF.
  const normalizedRaw = !body || raw.endsWith('\n') ? raw : `${raw}${frontMatterLineEnding(raw)}`
  return `${normalizedRaw}${body}`
}

function frontMatterLineEnding(raw: string): EditorLineEnding {
  return /^[^\n]*\r\n/.test(raw) ? '\r\n' : '\n'
}

const FRONT_MATTER_FENCE_LINE_RE = /^\uFEFF?(?:---|\+\+\+)[ \t]*$/

export function markdownFrontMatterInner(frontMatter: FrontMatter | null): string {
  if (!frontMatter) {
    return ''
  }
  // Why lines, not one strip-replace: on adjacent fences the closing line is also the opening pattern.
  const lines = frontMatter.raw.replace(/\r?\n$/, '').split(/\r?\n/)
  const last = lines.length - 1
  if (last > 0 && FRONT_MATTER_FENCE_LINE_RE.test(lines[last])) {
    lines.pop()
  }
  if (lines.length > 0) {
    lines.shift()
  }
  return lines.join('\n').trim()
}
