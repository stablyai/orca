import type { Element, ElementContent, Nodes, RootContent } from 'hast'
import type { AdfRecord } from './adf-nodes'

type HtmlNode = RootContent | ElementContent
type AdfMark = { type: string; attrs?: { href: string } }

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

/** An attachment image as a link to its file, so reading an issue as text downloads nothing. */
function imageNodes(image: Element, siteUrl: string, marks: AdfMark[]): AdfRecord[] {
  const source = property(image, 'src')
  const emoticon = /\/emoticons\/(\w+)\.\w+$/.exec(source)?.[1]
  if (emoticon) {
    return [{ type: 'text', text: EMOTICONS.get(emoticon) ?? `(${emoticon})`, marks }]
  }
  const url = absoluteHttpUrl(source, siteUrl)
  // Link decorations, not content.
  if (!url || property(image, 'className').includes('rendericon')) {
    return []
  }
  if (!/\/secure\/(?:attachment|thumbnail)\//.test(url)) {
    return [{ type: 'mediaInline', attrs: { url, alt: property(image, 'alt') } }]
  }
  // A thumbnail's own name is generated; the link around it leads to the file.
  const link = marks.find((mark) => mark.type === 'link') ?? { type: 'link', attrs: { href: url } }
  const encoded = /\/\d+_([^/?#]+)$/.exec(link.attrs?.href ?? '')?.[1] ?? 'Image'
  let text = encoded
  try {
    text = decodeURIComponent(encoded.replaceAll('+', ' '))
  } catch {
    // A name with a bare percent sign is already readable.
  }
  return [{ type: 'text', text, marks: [...marks.filter((mark) => mark !== link), link] }]
}

function inlineNodes(nodes: HtmlNode[], siteUrl: string, marks: AdfMark[] = []): AdfRecord[] {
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
      return imageNodes(node, siteUrl, marks)
    }
    if (node.tagName === 'a') {
      const href = absoluteHttpUrl(property(node, 'href'), siteUrl)
      // Jira strikes through the keys of resolved issues; the author did not.
      const children =
        property(node, 'className').includes('issue-link') &&
        node.children[0]?.type === 'element' &&
        node.children[0].tagName === 'del'
          ? node.children[0].children
          : node.children
      const link = href ? [{ type: 'link', attrs: { href } }] : []
      return inlineNodes(children, siteUrl, [...marks, ...link])
    }
    const mark = TEXT_MARKS.get(node.tagName)
    const content = inlineNodes(node.children, siteUrl, mark ? [...marks, { type: mark }] : marks)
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

function tableRows(node: Element): Element[] {
  return node.children.flatMap((child) =>
    child.type !== 'element' ? [] : child.tagName === 'tr' ? [child] : tableRows(child)
  )
}

function blockNode(element: Element, siteUrl: string): AdfRecord[] {
  const { tagName, children } = element
  const heading = /^h([1-6])$/.exec(tagName)
  if (heading) {
    const content = paragraph(inlineNodes(children, siteUrl))?.content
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
      return [{ type: 'blockquote', content: blockNodes(children, siteUrl) }]
    case 'ul':
    case 'ol':
      return [
        {
          type: tagName === 'ol' ? 'orderedList' : 'bulletList',
          content: children.flatMap((child) =>
            child.type === 'element'
              ? [{ type: 'listItem', content: blockNodes([child], siteUrl) }]
              : []
          )
        }
      ]
    case 'table':
      return [
        {
          type: 'table',
          content: tableRows(element).map((row) => ({
            type: 'tableRow',
            content: row.children.flatMap((cell) => {
              if (cell.type !== 'element') {
                return []
              }
              const content = blockNodes(cell.children, siteUrl)
              return [
                {
                  type: cell.tagName === 'th' ? 'tableHeader' : 'tableCell',
                  // An empty cell still holds its column.
                  content: content.length > 0 ? content : [{ type: 'paragraph', content: [] }]
                }
              ]
            })
          }))
        }
      ]
    default:
      return blockNodes(children, siteUrl)
  }
}

function blockNodes(nodes: HtmlNode[], siteUrl: string): AdfRecord[] {
  const blocks: AdfRecord[] = []
  let run: HtmlNode[] = []
  const flush = (): void => {
    const block = paragraph(inlineNodes(run, siteUrl))
    if (block) {
      blocks.push(block)
    }
    run = []
  }
  for (const node of nodes) {
    if (node.type === 'element' && holdsBlock(node)) {
      flush()
      blocks.push(...blockNode(node, siteUrl))
    } else {
      run.push(node)
    }
  }
  flush()
  return blocks
}

/** Server/DC bodies are wiki markup, which Markdown misreads; the HTML Jira renders from it becomes the document Cloud sends. */
export async function jiraBodyDocument(
  body: unknown,
  renderedHtml: unknown,
  siteUrl: string
): Promise<unknown> {
  if (typeof body !== 'string' || typeof renderedHtml !== 'string' || !renderedHtml.trim()) {
    return body
  }
  const { fromHtmlIsomorphic } = await import('hast-util-from-html-isomorphic')
  const content = blockNodes(fromHtmlIsomorphic(renderedHtml, { fragment: true }).children, siteUrl)
  return content.length > 0 ? { type: 'doc', content } : body
}
