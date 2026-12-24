import type { Blockquote, Nodes, PhrasingContent, Root } from 'mdast'
import {
  HTML_COMMENTS_ONLY,
  readGitHubCalloutKind
} from '../../../../shared/github/markdown/github-callouts'
import { stripHtmlComments } from '../../../../shared/text/html-comments'

const MARKER = /^\[!([a-z]+)\]/i

function phrasingText(node: PhrasingContent): string {
  if (node.type === 'html') {
    return stripHtmlComments(node.value)
  }
  if (node.type === 'image') {
    return `![${node.alt ?? ''}](${node.url})`
  }
  if (node.type === 'link') {
    return `[${node.children.map(phrasingText).join('')}](${node.url})`
  }
  if ('value' in node) {
    return node.value
  }
  return 'children' in node ? node.children.map(phrasingText).join('') : ''
}

function containsBreak(node: PhrasingContent): boolean {
  if (node.type === 'break') {
    return true
  }
  return 'children' in node && node.children.some(containsBreak)
}

// GitLab reads the rest of the marker line (which ends at a break node here) as the alert's title.
function takeGitLabCalloutTitle(quote: Blockquote): void {
  const markerIndex = quote.children.findIndex(
    (child) => child.type !== 'html' || !HTML_COMMENTS_ONLY.test(child.value)
  )
  const paragraph = quote.children[markerIndex]
  const children = paragraph?.type === 'paragraph' ? paragraph.children : []
  const first = children[0]
  const match = first?.type === 'text' ? MARKER.exec(first.value) : null
  const kind = readGitHubCalloutKind(match?.[1].toLowerCase())
  if (!match || !kind) {
    return
  }
  const lineEnd = children.findIndex((child) => child.type === 'break')
  const line = lineEnd === -1 ? children : children.slice(0, lineEnd)
  // A break inside an inline node would move the rest of that node (e.g. a link) into the title.
  if (line.some((child) => child.type !== 'break' && containsBreak(child))) {
    return
  }
  const title = line.map(phrasingText).join('').slice(match[0].length).trim()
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

function visit(node: Nodes): void {
  if (node.type === 'blockquote') {
    if (!node.data?.hProperties?.dataCallout) {
      takeGitLabCalloutTitle(node)
    }
    return
  }
  if (node.type !== 'list' && 'children' in node) {
    node.children.forEach(visit)
  }
}

/** Shows GitLab's titled alerts, which the shared GitHub rule leaves as quotes. */
export function remarkGitLabCalloutTitles(): (tree: Root) => void {
  return visit
}
