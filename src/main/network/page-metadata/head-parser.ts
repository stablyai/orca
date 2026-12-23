import { html, Parser, Tokenizer, type DefaultTreeAdapterMap, type Token } from 'parse5'
import { parser as xmlParser } from 'sax'

type Attrs = Map<string, string>
type HeadTags = { title: string | null; iconHref: string | null; meta: Attrs[]; closed: boolean }

function addTag(tags: HeadTags, name: string, attrs: Attrs): void {
  if (name === 'meta') {
    tags.meta.push(attrs)
  } else if (attrs.get('rel')?.toLowerCase().split(/\s+/).includes('icon')) {
    tags.iconHref ||= attrs.get('href') || null
  }
}

const normalizedTitle = (text: string): string => text.replace(/\s+/g, ' ').trim()

// Keep the first occurrence without parse5's linear search through every prior attribute.
class HeadTokenizer extends Tokenizer {
  private readonly names = new Set<string>()
  protected override _leaveAttrName(): void {
    const tag = this.currentToken
    if (tag && 'attrs' in tag) {
      if (!tag.attrs.length) {
        this.names.clear()
      }
      if (!this.names.has(this.currentAttr.name)) {
        this.names.add(this.currentAttr.name)
        tag.attrs.push(this.currentAttr)
      }
    }
  }
}

class HeadParser extends Parser<DefaultTreeAdapterMap> {
  closed = false

  override onEndTag(token: Token.TagToken): void {
    // Stray text can already have popped the head before its closing token arrives.
    if (
      !this.closed &&
      token.tagName === 'head' &&
      !this.currentNotInHTML &&
      !this.openElements.tmplCount &&
      !this.openElements.hasInSelectScope(html.TAG_ID.SELECT)
    ) {
      this.closed = true
      this.tokenizer.pause()
    }
    super.onEndTag(token)
  }
}

export function readHeadTags(
  source: string,
  xhtml = false,
  scope: 'head' | 'page' = 'head'
): HeadTags {
  const tags: HeadTags = { title: null, iconHref: null, meta: [], closed: false }
  if (xhtml) {
    readXml(source, tags)
    tags.title ||= null
    return tags
  }

  const parser = new HeadParser()
  parser.tokenizer = new HeadTokenizer(parser.options, parser)
  // The response can be a prefix. EOF would close an open head and title for us.
  parser.tokenizer.write(source, false)
  // Dev servers can stream metadata into the body. Avoid building its tree on ordinary pages.
  if (
    scope === 'page' &&
    parser.closed &&
    /<(?:title|link)[\s/>]/i.test(source.slice(parser.tokenizer.preprocessor.offset))
  ) {
    parser.tokenizer.resume()
  }
  tags.closed = parser.closed
  const current = parser.openElements.current
  const pending = parser.document.childNodes.toReversed()
  while (pending.length) {
    const node = pending.pop()
    if (!node || !('tagName' in node)) {
      continue
    }
    // HTML template contents live in a separate fragment. SVG can contain HTML descendants.
    for (let i = node.childNodes.length - 1; i >= 0; i--) {
      pending.push(node.childNodes[i])
    }
    if (node.namespaceURI !== html.NS.HTML) {
      continue
    }
    if (node.tagName === 'meta' || node.tagName === 'link') {
      addTag(tags, node.tagName, new Map(node.attrs.map(({ name, value }) => [name, value])))
    } else if (node.tagName === 'title' && tags.title === null && node !== current) {
      const text = node.childNodes.map((child) => ('value' in child ? child.value : '')).join('')
      tags.title = normalizedTitle(text)
    }
  }
  tags.title ||= null
  return tags
}

// XML self-closing tags and CDATA have different meanings from their HTML counterparts.
function readXml(source: string, tags: HeadTags): void {
  const parser = xmlParser(true, { xmlns: true })
  const stack: string[] = []
  let templates = 0
  let title: string[] | undefined
  parser.onopentag = (tag) => {
    const name = 'uri' in tag && (!tag.uri || tag.uri === html.NS.HTML) ? tag.local : ''
    stack.push(name)
    if (name === 'template') {
      templates++
    }
    if (!templates && 'uri' in tag) {
      if (name === 'title' && tags.title === null) {
        title = []
      } else if (name === 'meta' || name === 'link') {
        addTag(
          tags,
          name,
          new Map(Object.values(tag.attributes).map((attr) => [attr.name, attr.value]))
        )
      }
    }
  }
  parser.onclosetag = () => {
    const name = stack.pop()
    if (name === 'template') {
      templates--
    } else if (!templates && name === 'head') {
      tags.closed = true
    } else if (!templates && name === 'title' && title) {
      tags.title = normalizedTitle(title.join(''))
      title = undefined
    }
  }
  parser.ontext = parser.oncdata = (text) => {
    title?.push(text)
  }
  parser.onerror = () => parser.resume()
  parser.write(source)
}
