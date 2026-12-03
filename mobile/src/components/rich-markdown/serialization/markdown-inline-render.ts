import {
  createRawMarkdownCodeSpanScanner,
  type MarkdownCodeSpanScanner
} from '../../../../../src/shared/markdown/markdown-code-span-runs'
import {
  decodeMarkdownEntities,
  escapeAttr,
  escapeHtml,
  escapeLiteralHtml,
  isSafeUrl
} from './markdown-escaping'
import { routeMarkdownHref } from '../../markdown/links/markdown-href-routing'

/** Holds a workspace image's markdown path; the page resolves it, so the host loads `src` instead. */
export const WORKSPACE_IMAGE_PATH_ATTRIBUTE = 'data-workspace-path'

/** Holds the URL a bare-URL link was rendered from. */
export const BARE_URL_LINK_ATTRIBUTE = 'data-bare-url'

function imageSourceAttribute(href: string): string {
  const name =
    routeMarkdownHref(decodeMarkdownEntities(href)).kind === 'file'
      ? WORKSPACE_IMAGE_PATH_ATTRIBUTE
      : 'src'
  return `${name}="${escapeAttr(href)}"`
}

function linkTarget(target: string): [string, string] {
  const titled = target.match(/^(\S+)\s+"([^"]*)"$/)
  return titled ? [titled[1]!, ` title="${escapeAttr(titled[2]!)}"`] : [target, '']
}

const WORD_CHAR_BEFORE = /[\p{L}\p{M}\p{N}]$/u
const WORD_CHAR_AFTER = /^[\p{L}\p{M}\p{N}]/u

// ASCII is checked by char code: the Unicode regex costs far more per call on iOS JavaScriptCore.
const isAsciiWordCode = (code: number) =>
  (code >= 48 && code <= 57) || ((code | 32) >= 97 && (code | 32) <= 122)

// Out-of-range indexes give NaN, which reaches the regex with an empty slice and returns false.
function isWordCharBefore(text: string, index: number): boolean {
  const code = text.charCodeAt(index - 1)
  return code < 0x80
    ? isAsciiWordCode(code)
    : WORD_CHAR_BEFORE.test(text.slice(Math.max(0, index - 2), index))
}

function isWordCharAfter(text: string, index: number): boolean {
  const code = text.charCodeAt(index)
  return code < 0x80 ? isAsciiWordCode(code) : WORD_CHAR_AFTER.test(text.slice(index, index + 2))
}

// The token pattern keeps single-delimiter content from starting with the delimiter, so a doubled first char means `**`/`__`/`~~`.
function delimiterLength(token: string): number {
  return token[1] === token[0] ? 2 : 1
}

// Like CommonMark for word characters, `_` and `__` mark only at word edges, so snake_case stays text.
// A delimiter is inside a word when a word character touches it or its underscore run joins two (x__y__z).
// Checked here rather than with regex lookbehind, which drops iOS JavaScriptCore's scan to its slow interpreter.
function isInsideWord(text: string, start: number, token: string): boolean {
  const end = start + token.length
  const marker = delimiterLength(token)
  let runStart = start
  while (text[runStart - 1] === '_') {
    runStart--
  }
  let runEnd = end
  while (text[runEnd] === '_') {
    runEnd++
  }
  return (
    ((runStart === start || isWordCharAfter(text, start + marker)) &&
      isWordCharBefore(text, runStart)) ||
    ((runEnd === end || isWordCharBefore(text, end - marker)) && isWordCharAfter(text, runEnd))
  )
}

// Like CommonMark, a delimiter with whitespace on its inner side cannot open or close (`Name: ___ Date: ___`).
function hasInnerEdgeSpace(token: string): boolean {
  const marker = delimiterLength(token)
  return /\s/.test(token.charAt(marker)) || /\s/.test(token.charAt(token.length - marker - 1))
}

// Build global exec regex per recursive call: shared lastIndex would leak between nested parses. Escape text between recognized inline forms.
// Table cells and list items opt in to attribute-free `<br>` tokens, the only way they hold a line break.
// A backslash-escaped `\`, `*` or `_` stays text, so it cannot open emphasis.
// Link text may hold images (`[![CI](badge.svg)](actions)`); the lookahead keeps a `[` that cannot open a link to one scan.
// Like CommonMark, link text holds no links, so its pattern drops the link form and a bare URL in it stays text.
export function renderInline(text: string, allowLineBreaks = false, insideLink = false): string {
  const pattern = insideLink
    ? /(\\[\\*_](?:\\[\\*_])*|!\[[^\]]*\]\([^)]+\)|`+|~~[^~]+~~|\*\*(?:[^*_`]|\*[^*\n_`]+\*)*\*[^*\n_`]+\*(?:[^*_`]|\*[^*\n_`]+\*)*\*\*|\*(?:[^*\n_`]|\*\*[^*\n_`]+\*\*)*\*\*[^*\n_`]+\*\*(?:[^*\n_`]|\*\*[^*\n_`]+\*\*)*\*|\*\*[^*]+\*\*|__[^_]+__|\*[^*\n]+\*|_[^_\n]+_|https?:\/\/[^\s<>]+|<[bB][rR][ \t]*\/?>)/g
    : /(\\[\\*_](?:\\[\\*_])*|!\[[^\]]*\]\([^)]+\)|`+|~~[^~]+~~|\*\*(?:[^*_`]|\*[^*\n_`]+\*)*\*[^*\n_`]+\*(?:[^*_`]|\*[^*\n_`]+\*)*\*\*|\*(?:[^*\n_`]|\*\*[^*\n_`]+\*\*)*\*\*[^*\n_`]+\*\*(?:[^*\n_`]|\*\*[^*\n_`]+\*\*)*\*|\*\*[^*]+\*\*|__[^_]+__|\*[^*\n]+\*|_[^_\n]+_|\[(?=[^\]]+\]\([^)]+\))(?:[^\]]*!\[[^[\]]*\]\([^)]+\))*[^\]]*\]\([^)]+\)|https?:\/\/[^\s<>]+|<[bB][rR][ \t]*\/?>)/g
  let codeSpans: MarkdownCodeSpanScanner | undefined
  let output = ''
  let lastIndex = 0
  let match = pattern.exec(text)
  while (match !== null) {
    const token = match[0]
    if (
      /^[*_~]/.test(token) &&
      (hasInnerEdgeSpace(token) ||
        (token.startsWith('_') && isInsideWord(text, match.index, token)))
    ) {
      // A rejected emphasis token has no other alternative here, so it stays text (`2 * 3 * 4`). Resume after its whole
      // delimiter run: a later start inside the run would reuse the rejected delimiter (word__(x)__ read as word_<em>(x)</em>_).
      let next = match.index + 1
      while (text[next] === token[0]) {
        next++
      }
      pattern.lastIndex = next
      match = pattern.exec(text)
      continue
    }
    output += escapeHtml(text.slice(lastIndex, match.index))
    const image = token.match(/^!\[([^\]]*)\]\(([^)]+)\)$/)
    const link = token.match(/^\[((?:[^\]]*!\[[^[\]]*\]\([^)]+\))*[^\]]*)\]\(([^)]+)\)$/)
    if (token.startsWith('\\')) {
      output += token
    } else if (token.startsWith('<')) {
      output += allowLineBreaks ? '<br />' : escapeHtml(token)
    } else if (image && isSafeUrl(image[2])) {
      const [src, title] = linkTarget(image[2]!)
      output += `<img ${imageSourceAttribute(src)}${title} alt="${escapeAttr(image[1] ?? '')}" />`
    } else if (link && isSafeUrl(link[2])) {
      const [href, title] = linkTarget(link[2]!)
      output += `<a href="${escapeAttr(href)}"${title}>${renderInline(link[1]!, allowLineBreaks, true)}</a>`
    } else if (/^https?:\/\//i.test(token)) {
      const href = escapeAttr(token)
      output += insideLink
        ? escapeHtml(token)
        : `<a href="${href}" ${BARE_URL_LINK_ATTRIBUTE}="${href}">${escapeHtml(token)}</a>`
    } else if (token.startsWith('`')) {
      codeSpans ??= createRawMarkdownCodeSpanScanner(text)
      const spanEnd = codeSpans.findSpanEnd(match.index)
      if (spanEnd === null) {
        output += escapeHtml(token)
      } else {
        let code = text.slice(pattern.lastIndex, spanEnd - token.length).replace(/\r\n?|\n/g, ' ')
        if (code.startsWith(' ') && code.endsWith(' ') && /[^ ]/.test(code)) {
          code = code.slice(1, -1)
        }
        output += `<code>${escapeLiteralHtml(code)}</code>`
        pattern.lastIndex = spanEnd
      }
    } else if (token.startsWith('~~')) {
      output += `<s>${renderInline(token.slice(2, -2), allowLineBreaks, insideLink)}</s>`
    } else if (token.startsWith('**') || token.startsWith('__')) {
      output += `<strong>${renderInline(token.slice(2, -2), allowLineBreaks, insideLink)}</strong>`
    } else if (image || link) {
      output += escapeHtml(token)
    } else {
      output += `<em>${renderInline(token.slice(1, -1), allowLineBreaks, insideLink)}</em>`
    }
    lastIndex = pattern.lastIndex
    match = pattern.exec(text)
  }
  return output + escapeHtml(text.slice(lastIndex))
}
