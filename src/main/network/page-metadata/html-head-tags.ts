import { decodeHtmlEntities } from '../../../shared/text/html-entities'
import { htmlStartTagEnd } from '../../../shared/text/html-start-tag-end'

// Tag scans only move forward: rescanning from every unclosed opener is quadratic on
// a malformed page, and this parse blocks the main or runtime event loop.

// Elements whose text is never markup, so a "<!--" or tag inside them is not one.
const RAW_TEXT = new Set(['script', 'style', 'title'])

/** Walks every start tag, so a comment opener inside an attribute is not taken for a comment. */
function* htmlStartTags(html: string, tagName: string): Generator<{ start: number; end: number }> {
  const markup = /<!--|<([a-z][^\s/>]*)/gi
  for (let match = markup.exec(html); match; match = markup.exec(html)) {
    const name = match[1]?.toLowerCase()
    if (!name) {
      // "<!-->" is a whole comment, so its closer may overlap the opener.
      const close = html.indexOf('-->', markup.lastIndex - 2)
      if (close === -1) {
        return
      }
      markup.lastIndex = close + 3
      continue
    }
    const start = markup.lastIndex
    const end = htmlStartTagEnd(html, start)
    if (end === -1) {
      return
    }
    if (name === tagName) {
      yield { start, end }
    }
    markup.lastIndex = end + 1
    if (RAW_TEXT.has(name)) {
      const close = new RegExp(`</${name}(?=[\\s/>])`, 'gi')
      close.lastIndex = end + 1
      if (!close.test(html)) {
        return
      }
      markup.lastIndex = close.lastIndex
    }
  }
}

/** Attributes of each `<tagName ...>` in document order; stops at the first unclosed tag. */
export function* htmlTagAttributes(html: string, tagName: string): Generator<Map<string, string>> {
  for (const { start, end } of htmlStartTags(html, tagName)) {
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

export function extractHtmlTitle(html: string): string | null {
  const [title] = htmlStartTags(html, 'title')
  if (!title) {
    return null
  }
  const close = /<\/title>/gi
  close.lastIndex = title.end + 1
  const end = close.exec(html)
  if (!end) {
    return null
  }
  return normalizeHtmlText(html.slice(title.end + 1, end.index)) || null
}

export function findIconHref(html: string): string | null {
  for (const attributes of htmlTagAttributes(html, 'link')) {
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
