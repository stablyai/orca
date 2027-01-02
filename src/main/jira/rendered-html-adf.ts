import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import type { Element, ElementContent, Nodes, RootContent } from 'hast'
import type { JiraMediaFormat } from '#shared/jira/jira-attachment-image'
import type { AdfRecord } from './adf-nodes'
import { isMarkdownSource } from './adf-wiki-markup'

type HtmlNode = RootContent | ElementContent
type AdfMark = { type: string; attrs?: { href: string } }
type BodyTarget = { siteUrl: string; mediaFormat?: JiraMediaFormat }

const MAX_HTML_LENGTH = 256 * 1024
const MAX_HTML_ELEMENTS = 3000
const MAX_HTML_DEPTH = 64
const MAX_HTML_LINES = 5000

const TEXT_MARKS = new Map([
  ['b', 'strong'],
  ['strong', 'strong'],
  ['em', 'em'],
  ['i', 'em'],
  ['cite', 'em'],
  ['del', 'strike'],
  ['tt', 'code'],
  ['code', 'code']
])
const BLOCK_TAGS = new Set('p h1 h2 h3 h4 h5 h6 ul ol li pre blockquote hr table div'.split(' '))
const VOID_TAGS = new Set('br hr img input col wbr param embed'.split(' '))
// Jira draws these as icons with no text, also inside prose such as `getBinary(i)`: keep what was typed.
const EMOTICONS = new Map([
  ['check', '(/)'],
  ['error', '(x)'],
  ['warning', '(!)'],
  ['information', '(i)'],
  ['help_16', '(?)'],
  ['add', '(+)'],
  ['forbidden', '(-)'],
  ['lightbulb_on', '(on)'],
  ['lightbulb', '(off)'],
  ['star_yellow', '(*)'],
  ['star_red', '(*r)'],
  ['star_green', '(*g)'],
  ['star_blue', '(*b)'],
  ['thumbs_up', '(y)'],
  ['thumbs_down', '(n)'],
  ['smile', ':)'],
  ['sad', ':('],
  ['tongue', ':P'],
  ['biggrin', ':D'],
  ['wink', ';)']
])

function property(element: Element, name: string): string {
  const value = element.properties[name]
  return Array.isArray(value) ? value.join(' ') : typeof value === 'string' ? value : ''
}

function rawText(node: Nodes): string {
  return node.type === 'text'
    ? node.value
    : 'children' in node
      ? node.children.map(rawText).join('')
      : ''
}

function holdsBlock(node: HtmlNode): boolean {
  return node.type === 'element' && (BLOCK_TAGS.has(node.tagName) || node.children.some(holdsBlock))
}

function absoluteHttpUrl(value: string, siteUrl: string): string | null {
  if (!value || value.startsWith('#')) {
    return null
  }
  try {
    const url = new URL(value, siteUrl)
    return /^(?:https?|mailto):$/.test(url.protocol) ? url.href : null
  } catch {
    return null
  }
}

function linkMark(href: string): AdfMark {
  return { type: 'link', attrs: { href } }
}

/** `shot 1.png` for `/secure/attachment/5/5_shot+1.png`. */
function attachmentName(href: string): string | null {
  const encoded = /\/\d+_([^/?#]+)$/.exec(href)?.[1]
  if (!encoded) {
    return null
  }
  try {
    return decodeURIComponent(encoded.replaceAll('+', ' '))
  } catch {
    // A name with a bare percent sign is already readable.
    return encoded
  }
}

/** An attachment image as a reference where the reader shows those, else as a link: text reads download nothing. */
function imageNodes(image: Element, target: BodyTarget, marks: AdfMark[]): AdfRecord[] {
  const source = property(image, 'src')
  const emoticon = /\/emoticons\/(\w+)\.\w+$/.exec(source)?.[1]
  if (emoticon) {
    return [{ type: 'text', text: EMOTICONS.get(emoticon) ?? `(${emoticon})`, marks }]
  }
  const url = absoluteHttpUrl(source, target.siteUrl)
  // Link decorations, not content.
  if (!url || property(image, 'className').includes('rendericon')) {
    return []
  }
  const attachmentId = /\/secure\/(?:attachment|thumbnail)\/(\d+)\//.exec(url)?.[1]
  const outerLink = marks.find((mark) => mark.type === 'link')
  if (!attachmentId && !outerLink) {
    return [{ type: 'mediaInline', attrs: { url, alt: property(image, 'alt') } }]
  }
  // A thumbnail's own name is generated; the link around it leads to the file.
  const link = outerLink ?? linkMark(url)
  const href = link.attrs?.href ?? url
  const text = attachmentName(href) ?? (property(image, 'alt') || 'Image')
  return attachmentId && target.mediaFormat
    ? [{ type: 'mediaInline', attrs: { id: attachmentId, alt: text, href } }]
    : [{ type: 'text', text, marks: [...marks.filter((mark) => mark !== link), link] }]
}

/** An embedded file as a link to it, or null when its address is no web address. */
function embeddedFileNodes(element: Element, target: BodyTarget): AdfRecord[] | null {
  const source = property(element, element.tagName === 'object' ? 'data' : 'src')
  const href = absoluteHttpUrl(source, target.siteUrl)
  return href
    ? [{ type: 'text', text: attachmentName(href) ?? href, marks: [linkMark(href)] }]
    : null
}

/** What a link shows. Jira strikes through the keys of resolved issues; the author did not. */
function anchorChildren(anchor: Element): HtmlNode[] {
  const [first] = anchor.children
  return property(anchor, 'className').includes('issue-link') &&
    first?.type === 'element' &&
    first.tagName === 'del'
    ? first.children
    : anchor.children
}

/** Orca opens no other kind of link, so its address stays readable, as in `Share (file://srv/a)`. */
function unopenedAddressNodes(anchor: Element, marks: AdfMark[]): AdfRecord[] {
  const address = property(anchor, 'href')
  const shown = rawText(anchor).trim()
  return /^(?:#|$)/.test(address) || [address, address.replace(/^\w+:/, '')].includes(shown)
    ? []
    : [{ type: 'text', text: shown ? ` (${address})` : address, marks }]
}

function inlineNodes(nodes: HtmlNode[], target: BodyTarget, marks: AdfMark[] = []): AdfRecord[] {
  return nodes.flatMap((node): AdfRecord[] => {
    if (node.type === 'text') {
      return [{ type: 'text', text: node.value.replace(/[ \t\r\n]+/g, ' '), marks }]
    }
    if (node.type !== 'element') {
      return []
    }
    if (node.tagName === 'br') {
      return [{ type: 'hardBreak' }]
    }
    if (node.tagName === 'img') {
      return imageNodes(node, target, marks)
    }
    if (node.tagName === 'object' || node.tagName === 'embed') {
      const file = embeddedFileNodes(node, target)
      if (file) {
        return file
      }
    }
    if (node.tagName === 'a') {
      const href = absoluteHttpUrl(property(node, 'href'), target.siteUrl)
      return href
        ? inlineNodes(anchorChildren(node), target, [...marks, linkMark(href)])
        : [
            ...inlineNodes(anchorChildren(node), target, marks),
            ...unopenedAddressNodes(node, marks)
          ]
    }
    const mark = TEXT_MARKS.get(node.tagName)
    const content = inlineNodes(node.children, target, mark ? [...marks, { type: mark }] : marks)
    // Markdown has no superscript, and 10^6 must not read as 106.
    return node.tagName === 'sup' && content.length > 0
      ? [{ type: 'text', text: '^', marks }, ...content]
      : content
  })
}

/** Inline content as one paragraph, without the source HTML's indentation around lines. */
function paragraph(content: AdfRecord[]): AdfRecord | null {
  const kept: AdfRecord[] = []
  for (const node of content) {
    const previous = kept.at(-1)
    const atLineStart = !previous || previous.type === 'hardBreak'
    if (node.type === 'hardBreak') {
      if (previous) {
        kept.push(node)
      }
    } else if (typeof node.text === 'string') {
      const text = atLineStart ? node.text.replace(/^ /, '') : node.text
      if (text) {
        kept.push({ ...node, text })
      }
    } else {
      kept.push(node)
    }
  }
  while (kept.at(-1)?.type === 'hardBreak' || kept.at(-1)?.text === ' ') {
    kept.pop()
  }
  // Jira writes blank lines and empty cells as a lone non-breaking space.
  const blank = kept.every((node) => typeof node.text === 'string' && !node.text.trim())
  return blank ? null : { type: 'paragraph', content: kept }
}

function childElements(node: Element): Element[] {
  return node.children.filter((child) => child.type === 'element')
}

function tableRows(node: Element): Element[] {
  return childElements(node).flatMap((child) =>
    child.tagName === 'tr' ? [child] : tableRows(child)
  )
}

function tableCellNode(cell: Element, target: BodyTarget): AdfRecord {
  const content = blockNodes(cell.children, target)
  return {
    type: cell.tagName === 'th' ? 'tableHeader' : 'tableCell',
    // An empty cell still holds its column.
    content: content.length > 0 ? content : [{ type: 'paragraph', content: [] }]
  }
}

function blockNode(element: Element, target: BodyTarget): AdfRecord[] {
  const { tagName, children } = element
  const heading = /^h([1-6])$/.exec(tagName)
  if (heading) {
    const content = paragraph(inlineNodes(children, target))?.content
    return content ? [{ type: 'heading', attrs: { level: Number(heading[1]) }, content }] : []
  }
  switch (tagName) {
    case 'hr':
      return [{ type: 'rule' }]
    case 'pre': {
      const language = /(?:^|\s)code-(\w+)/.exec(property(element, 'className'))?.[1]
      const text = rawText(element).replace(/\n$/, '')
      return [{ type: 'codeBlock', attrs: { language }, content: [{ type: 'text', text }] }]
    }
    case 'blockquote':
      return [{ type: 'blockquote', content: blockNodes(children, target) }]
    case 'ul':
    case 'ol': {
      const items = childElements(element).map((child) => ({
        type: 'listItem',
        content: blockNodes([child], target)
      }))
      return [{ type: tagName === 'ol' ? 'orderedList' : 'bulletList', content: items }]
    }
    case 'table': {
      const rows = tableRows(element).map((row) => ({
        type: 'tableRow',
        content: childElements(row).map((cell) => tableCellNode(cell, target))
      }))
      return [{ type: 'table', content: rows }]
    }
    default:
      return blockNodes(children, target)
  }
}

function blockNodes(nodes: HtmlNode[], target: BodyTarget): AdfRecord[] {
  const blocks: AdfRecord[] = []
  let run: HtmlNode[] = []
  const flush = (): void => {
    const block = paragraph(inlineNodes(run, target))
    if (block) {
      blocks.push(block)
    }
    run = []
  }
  for (const node of nodes) {
    if (node.type === 'element' && holdsBlock(node)) {
      flush()
      blocks.push(...blockNode(node, target))
    } else {
      run.push(node)
    }
  }
  flush()
  return blocks
}

/** Checked before parsing: the parser and the walkers above recurse once per level. */
function isWithinHtmlLimits(html: string): boolean {
  if (html.length > MAX_HTML_LENGTH) {
    return false
  }
  let lines = 0
  for (let at = html.indexOf('\n'); at !== -1; at = html.indexOf('\n', at + 1)) {
    if (++lines > MAX_HTML_LINES) {
      return false
    }
  }
  const open: string[] = []
  let elements = 0
  for (const [, closing, name] of html.matchAll(/<(\/?)([a-z][a-z0-9]*)/gi)) {
    const tag = name.toLowerCase()
    if (closing) {
      if (open.at(-1) === tag) {
        open.pop()
      }
    } else if (
      ++elements > MAX_HTML_ELEMENTS ||
      (!VOID_TAGS.has(tag) && open.push(tag) > MAX_HTML_DEPTH)
    ) {
      return false
    }
  }
  return true
}

/** Server/DC bodies are wiki markup, which Markdown misreads; the HTML Jira renders from it becomes the document Cloud sends. */
export async function jiraBodyDocument(
  body: unknown,
  renderedHtml: unknown,
  target: BodyTarget
): Promise<unknown> {
  if (
    typeof body !== 'string' ||
    typeof renderedHtml !== 'string' ||
    isMarkdownSource(body) ||
    !isWithinHtmlLimits(renderedHtml)
  ) {
    return body
  }
  // Keeps an issue with many comments from converting them all in one turn.
  await yieldToEventLoop()
  const { fromHtmlIsomorphic } = await import('hast-util-from-html-isomorphic')
  const content = blockNodes(fromHtmlIsomorphic(renderedHtml, { fragment: true }).children, target)
  return content.length > 0 ? { type: 'doc', content } : body
}
