import type { Blockquote, Nodes, PhrasingContent, Root } from 'mdast'
import { readGitHubCalloutKind } from '../../../../shared/github/markdown/github-callouts'

const MARKER = /^\[!([a-z]+)\]/i

function phrasingText(node: PhrasingContent): string {
  if ('value' in node) {
    return node.value
  }
  return 'children' in node ? node.children.map(phrasingText).join('') : ''
}

// GitLab reads the rest of the marker line (which ends at a break node here) as the alert's title.
function takeGitLabCalloutTitle(quote: Blockquote): void {
  const paragraph = quote.children[0]
  const children = paragraph?.type === 'paragraph' ? paragraph.children : []
  const first = children[0]
  const match = first?.type === 'text' ? MARKER.exec(first.value) : null
  const kind = readGitHubCalloutKind(match?.[1].toLowerCase())
  if (!match || !kind) {
    return
  }
  const lineEnd = children.findIndex((child) => child.type === 'break')
  const line = lineEnd === -1 ? children : children.slice(0, lineEnd)
  const title = line.map(phrasingText).join('').slice(match[0].length).trim()
  if (!title) {
    return
  }
  children.splice(0, line.length + 1)
  if (children.length === 0) {
    quote.children.shift()
  }
  quote.data = {
    ...quote.data,
    hProperties: { ...quote.data?.hProperties, dataCallout: kind, dataCalloutTitle: title }
  }
}

function visit(node: Nodes): void {
  if (node.type === 'blockquote' && !node.data?.hProperties?.dataCallout) {
    takeGitLabCalloutTitle(node)
  }
  if (node.type !== 'list' && 'children' in node) {
    node.children.forEach(visit)
  }
}

/** Shows GitLab's titled alerts, which the shared GitHub rule leaves as quotes. */
export function remarkGitLabCalloutTitles(): (tree: Root) => void {
  return visit
}
