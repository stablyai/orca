import type { Nodes } from 'mdast'
import { parseCodexFileCitation } from '#shared/native-chat/file-access/codex-file-citation'
import { ownRetainedString } from '../../../../shared/text/own-retained-string'

export function hasLiteralMath(node: Nodes | undefined): boolean {
  if (!node) {
    return false
  }
  return (
    node.data?.mathComplete === false ||
    node.data?.mathLiteral === true ||
    ('children' in node && node.children.some(hasLiteralMath))
  )
}

export function shiftMarkdownPositions(
  node: Nodes,
  offset: number,
  lines: number,
  columns = 0
): void {
  if (node.position) {
    for (const point of [node.position.start, node.position.end]) {
      if (point.offset !== undefined) {
        point.offset -= offset
      }
      point.line -= lines
      if (columns) {
        point.column -= columns
      }
    }
  }
  if ('children' in node) {
    node.children.forEach((child) => shiftMarkdownPositions(child, offset, lines, columns))
  }
}

// Each saved string must point into this version. Otherwise every row can retain an older reply.
export function rereadMarkdownNode<T extends Nodes>(
  node: T,
  text: string,
  mode: 'inline' | 'flatList' | 'list' = 'inline'
): T | undefined {
  // The citation label is generated and has no source offsets of its own.
  if (node.type === 'link' && node.data?.nativeChatDetectedPath) {
    const start = node.position?.start.offset
    const citation = start === undefined ? null : parseCodexFileCitation(text, start)
    if (citation?.href !== node.url || citation.end !== node.position?.end.offset) {
      return
    }
    return { ...node, url: citation.href, children: [{ type: 'text', value: citation.label }] }
  }
  if (node.data && node.type !== 'listItem') {
    return
  }
  if (node.type === 'text' || node.type === 'inlineCode') {
    const from = node.position?.start.offset
    const to = node.position?.end.offset
    if (from === undefined || to === undefined) {
      return
    }
    const pad = node.type === 'inlineCode' ? 1 : 0
    const value = text.slice(from + pad, to - pad)
    if (value === node.value) {
      return { ...node, value }
    }
    // The parser strips list indentation after a line break.
    if (
      node.type === 'text' &&
      mode === 'list' &&
      node.value.includes('\n') &&
      value.replace(/\n +/g, '\n') === node.value
    ) {
      return { ...node, value: ownRetainedString(node.value) }
    }
    return
  }
  if (
    (node.type !== 'link' || mode === 'flatList') &&
    (node.type !== 'list' || mode !== 'list') &&
    node.type !== 'listItem' &&
    node.type !== 'tableCell' &&
    node.type !== 'paragraph' &&
    node.type !== 'strong' &&
    node.type !== 'emphasis' &&
    node.type !== 'delete'
  ) {
    return
  }
  const children: Nodes[] = []
  for (const child of node.children) {
    const updated = rereadMarkdownNode(child, text, mode)
    if (!updated) {
      return
    }
    children.push(updated)
  }
  if (node.type === 'link') {
    // Destinations and titles may be decoded. Keep their values without pinning an older reply.
    return {
      ...node,
      children,
      url: ownRetainedString(node.url),
      ...(node.title ? { title: ownRetainedString(node.title) } : {})
    }
  }
  return { ...node, children }
}
