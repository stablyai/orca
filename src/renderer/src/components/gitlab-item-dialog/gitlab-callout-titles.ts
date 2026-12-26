import type { Blockquote, Nodes, PhrasingContent, Root } from 'mdast'
import type { VFile } from 'vfile'
import { HTML_COMMENTS_ONLY, readGitHubCalloutKind } from '#shared/github/markdown/github-callouts'
import { stripHtmlComments } from '#shared/text/html-comments'

const MARKER = /^\[!([a-z]+)\]/i

// GitLab shows a title's Markdown unprocessed, so links, images and references keep their source.
const SHOWN_AS_SOURCE: ReadonlySet<string> = new Set([
  'link',
  'linkReference',
  'image',
  'imageReference',
  'footnoteReference',
  'html'
])

function titleText(node: PhrasingContent, source: string): string {
  if (node.position && SHOWN_AS_SOURCE.has(node.type)) {
    return stripHtmlComments(source.slice(node.position.start.offset, node.position.end.offset))
  }
  if ('value' in node) {
    return node.value
  }
  return 'children' in node ? node.children.map((child) => titleText(child, source)).join('') : ''
}

function spansLines({ position }: PhrasingContent): boolean {
  return position !== undefined && position.end.line > position.start.line
}

// GitLab reads the rest of the marker line (which ends at a break node here) as the alert's title.
function takeGitLabCalloutTitle(quote: Blockquote, source: string): void {
  const markerIndex = quote.children.findIndex(
    (child) => child.type !== 'html' || !HTML_COMMENTS_ONLY.test(child.value)
  )
  const paragraph = quote.children[markerIndex]
  const children = paragraph?.type === 'paragraph' ? paragraph.children : []
  const first = children[0]
  // Read from the source, where an escaped marker (`\[!note] text`) is still told apart.
  const match =
    first?.type === 'text' ? MARKER.exec(source.slice(paragraph?.position?.start.offset)) : null
  const kind = readGitHubCalloutKind(match?.[1].toLowerCase())
  if (!match || !kind) {
    return
  }
  const lineEnd = children.findIndex((child) => child.type === 'break')
  const line = lineEnd === -1 ? children : children.slice(0, lineEnd)
  // An inline node that crosses lines would move the rest of itself (e.g. a link) into the title.
  if (line.some(spansLines)) {
    return
  }
  const title = line
    .map((child) => titleText(child, source))
    .join('')
    .slice(match[0].length)
    .trim()
  if (!title) {
    return
  }
  children.splice(0, line.length + 1)
  if (children.length === 0) {
    quote.children.splice(markerIndex, 1)
  }
  quote.data = {
    ...quote.data,
    hProperties: { ...quote.data?.hProperties, dataCallout: kind, dataCalloutTitle: title }
  }
}

function visit(node: Nodes, source: string): void {
  if (node.type === 'blockquote') {
    if (!node.data?.hProperties?.dataCallout) {
      takeGitLabCalloutTitle(node, source)
    }
    return
  }
  if (node.type !== 'list' && 'children' in node) {
    node.children.forEach((child) => visit(child, source))
  }
}

/** Shows GitLab's titled alerts, which the shared GitHub rule leaves as quotes. */
export function remarkGitLabCalloutTitles(): (tree: Root, file: VFile) => void {
  return (tree, file) => visit(tree, String(file))
}
