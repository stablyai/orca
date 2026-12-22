import { decodeHtmlEntities } from '../../../shared/text/html-entities'
import { htmlStartTagEnd } from '../../../shared/text/html-start-tag-end'

// Resume after the complete tag or comment to avoid quadratic rescans of malformed input.
function* htmlTags(
  html: string,
  tagName: string,
  xhtml = false
): Generator<{ start: number; end: number }, void> {
  const open = /<!--|<[a-z][^\t\n\f\r />]*/gi
  const commentEnd = /--!?>/g
  let match: RegExpExecArray | null
  while ((match = open.exec(html))) {
    if (match[0] === '<!--') {
      if (html[open.lastIndex] === '>' || html.startsWith('->', open.lastIndex)) {
        continue
      }
      commentEnd.lastIndex = open.lastIndex
      if (!commentEnd.test(html)) {
        return
      }
      open.lastIndex = commentEnd.lastIndex
      continue
    }
    const start = open.lastIndex
    const end = htmlStartTagEnd(html, start)
    if (end === -1) {
      return
    }
    open.lastIndex = end + 1
    const name = match[0].slice(1).toLowerCase()
    const selfClosing = xhtml && html[end - 1] === '/'
    if (name === tagName && !(selfClosing && name === 'title')) {
      yield { start, end }
    }
    // A comment marker in literal text does not start an HTML comment.
    if (
      !selfClosing &&
      (name === 'script' || name === 'style' || name === 'title' || name === 'textarea')
    ) {
      const close = new RegExp(`</${name}\\s*>`, 'gi')
      close.lastIndex = open.lastIndex
      if (!close.test(html)) {
        return
      }
      open.lastIndex = close.lastIndex
    }
  }
}

/** Attributes of each `<tagName ...>` in document order; stops at the first unclosed tag. */
export function* htmlTagAttributes(
  html: string,
  tagName: string,
  xhtml = false
): Generator<Map<string, string>> {
  for (const { start, end } of htmlTags(html, tagName, xhtml)) {
    const tag = html.slice(start, end)
    const attributes = new Map<string, string>()
    // Names start after whitespace so a long unquoted run cannot backtrack from every offset.
    for (const [, name, double, single, bare] of tag.matchAll(
      /(?:^|\s)([^\s"'<>/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g
    )) {
      attributes.set(name.toLowerCase(), double ?? single ?? bare ?? '')
    }
    yield attributes
  }
}

export function extractHtmlTitle(html: string, xhtml = false): string | null {
  const title = htmlTags(html, 'title', xhtml).next().value
  if (!title) {
    return null
  }
  const tagEnd = title.end
  const close = /<\/title\s*>/gi
  close.lastIndex = tagEnd + 1
  const end = close.exec(html)
  if (!end) {
    return null
  }
  return normalizeHtmlText(html.slice(tagEnd + 1, end.index)) || null
}

export function findIconHref(html: string, xhtml = false): string | null {
  for (const attributes of htmlTagAttributes(html, 'link', xhtml)) {
    const rel = attributes.get('rel')?.toLowerCase().split(/\s+/) ?? []
    const href = attributes.get('href')
    if (rel.includes('icon') && href) {
      return decodeHtmlEntities(href)
    }
  }
  return null
}

/** Decodes entities and collapses whitespace, as a browser shows the text. */
export function normalizeHtmlText(text: string): string {
  return decodeHtmlEntities(text).replace(/\s+/g, ' ').trim()
}
