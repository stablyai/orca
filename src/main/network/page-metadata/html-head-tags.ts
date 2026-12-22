import { decodeHtmlEntities } from '../../../shared/text/html-entities'
import { htmlStartTagEnd } from '../../../shared/text/html-start-tag-end'

function closingTag(
  html: string,
  from: number,
  name: string,
  xhtml: boolean
): { start: number; end: number } | null {
  const script = name === 'script' && !xhtml
  const close = script
    ? /<!(?=--)|-->|<\/?script(?=[\t\n\f\r />])/gi
    : new RegExp(`</${name}(?=[\\t\\n\\f\\r />])${xhtml ? '|<!--|<!\\[CDATA\\[' : ''}`, 'gi')
  let scriptState: 'none' | 'escaped' | 'double' = 'none'
  close.lastIndex = from
  let match: RegExpExecArray | null
  while ((match = close.exec(html))) {
    if (script) {
      // In a double-escaped script, the first closing tag only ends the inner escape.
      if (match[0] === '<!') {
        if (scriptState === 'none') {
          scriptState = 'escaped'
        }
        continue
      }
      if (match[0] === '-->') {
        scriptState = 'none'
        continue
      }
      if (match[0][1] !== '/') {
        if (scriptState === 'escaped') {
          scriptState = 'double'
        }
        continue
      }
      if (scriptState === 'double') {
        scriptState = 'escaped'
        continue
      }
    } else if (match[0].startsWith('<!')) {
      const marker = match[0] === '<!--' ? '-->' : ']]>'
      const end = html.indexOf(marker, close.lastIndex)
      if (end === -1) {
        return null
      }
      close.lastIndex = end + marker.length
      continue
    }
    const end = htmlStartTagEnd(html, close.lastIndex)
    return end === -1 ? null : { start: match.index, end }
  }
  return null
}

// Resume after the complete tag or comment to avoid quadratic rescans of malformed input.
function* htmlTags(
  html: string,
  tagName: string,
  xhtml = false
): Generator<{ start: number; end: number }, void> {
  const open = /<!--|<!\[CDATA\[|<[!?]|<\/(?![a-z])|<\/?[a-z][^\t\n\f\r />]*/gi
  const commentEnd = /--!?>/g
  const foreignRoots: string[] = []
  let templates = 0
  let match: RegExpExecArray | null
  while ((match = open.exec(html))) {
    const foreign = foreignRoots.length > 0 && foreignRoots.at(-1) !== 'foreignobject'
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
    // Outside XML or foreign content, bogus comments end at the first greater-than sign.
    if (match[0].startsWith('<!') || match[0] === '<?' || match[0] === '</') {
      const cdata = (xhtml || foreign) && match[0].startsWith('<![')
      const delimiter = cdata ? ']]>' : xhtml && match[0] === '<?' ? '?>' : '>'
      const end = html.indexOf(delimiter, open.lastIndex)
      if (end === -1) {
        return
      }
      open.lastIndex = end + delimiter.length
      continue
    }
    const start = open.lastIndex
    const end = htmlStartTagEnd(html, start)
    if (end === -1) {
      return
    }
    open.lastIndex = end + 1
    const closing = match[0][1] === '/'
    const name = match[0].slice(closing ? 2 : 1).toLowerCase()
    if (closing) {
      if (name === foreignRoots.at(-1)) {
        foreignRoots.pop()
      } else if (name === 'template' && templates) {
        templates--
      }
      continue
    }
    if (!xhtml && (name === 'svg' || name === 'math' || (foreign && name === 'foreignobject'))) {
      if (html[end - 1] !== '/') {
        foreignRoots.push(name)
      }
      continue
    }
    const selfClosing = (xhtml || foreign) && html[end - 1] === '/'
    if (!foreign && name === 'template' && !selfClosing) {
      templates++
    }
    if (!xhtml && !foreign && name === 'plaintext') {
      return
    }
    if (!templates && !foreign && name === tagName && !(selfClosing && name === 'title')) {
      yield { start, end }
    }
    // A comment marker in literal text does not start an HTML comment.
    if (
      !selfClosing &&
      (/^(script|style|title|textarea)$/.test(name) ||
        (!xhtml && !foreign && /^(iframe|noembed|noframes|noscript|xmp)$/.test(name)))
    ) {
      const close = closingTag(html, open.lastIndex, name, xhtml || foreign)
      if (!close) {
        return
      }
      open.lastIndex = close.end + 1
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
  const close = closingTag(html, title.end + 1, 'title', xhtml)
  if (!close) {
    return null
  }
  const text = html.slice(title.end + 1, close.start)
  const content = xhtml
    ? text.replace(
        /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>/g,
        (_, literal?: string) => literal?.replaceAll('&', '&amp;') ?? ''
      )
    : text
  return normalizeHtmlText(content) || null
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
