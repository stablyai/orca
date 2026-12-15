import type { ListItem, Nodes, Root } from 'mdast'
import { ownRetainedString } from '../../../../shared/text/own-retained-string'
import { shiftMarkdownPositions } from './markdown-block-tree'
import type { MarkdownBlock, MarkdownBlockSplit } from './markdown-top-level-blocks'

// Each saved string must point into this version. Otherwise every item can retain an older reply.
function readItem<T extends Nodes>(node: T, text: string): T | undefined {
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
    return value === node.value ? { ...node, value } : undefined
  }
  if (
    node.type !== 'listItem' &&
    node.type !== 'paragraph' &&
    node.type !== 'strong' &&
    node.type !== 'emphasis' &&
    node.type !== 'delete'
  ) {
    return
  }
  const children: Nodes[] = []
  for (const child of node.children) {
    const updated = readItem(child, text)
    if (!updated) {
      return
    }
    children.push(updated)
  }
  return { ...node, children }
}

function hasNestedBlockInOpenItem(item: ListItem | undefined): boolean {
  // A bare list marker or unfinished fence opener can still become paragraph text.
  return (
    item?.children.some((node) => {
      if (node.type === 'list') {
        return node.children.length > 1 || node.children[0]?.children.length > 0
      }
      return node.type === 'code' && node.position?.start.line !== node.position?.end.line
    }) ?? false
  )
}

export function appendToTightList(
  previous: MarkdownBlockSplit,
  source: string,
  math: boolean,
  parse: (source: string) => Root,
  base: number
): MarkdownBlockSplit | undefined {
  const last = previous.blocks.at(-1)
  const list = last?.tree?.children[0]
  if (
    !last ||
    list?.type !== 'list' ||
    list.position?.start.offset !== 0 ||
    list.spread ||
    list.children.length < 3 ||
    (previous.blocks.length > 1 && !previous.tailCutConfirmed) ||
    last.literalMath ||
    // Skip inline links before copying any earlier items.
    last.text.includes('](') ||
    math !== (last.end !== undefined)
  ) {
    return
  }
  // Chat preserves typed ordinals once two numbers differ. Reparse a second item to detect that change.
  const previousItem = list.children.at(-2)
  const open = previousItem?.position?.start
  if (!open?.offset || open.column !== 1 || open.line !== list.children.length - 1) {
    return
  }
  // Avoid retrying a known unsupported tail on every reveal.
  if (
    previousItem?.children.some((node) => node.type !== 'paragraph') ||
    hasNestedBlockInOpenItem(list.children.at(-1))
  ) {
    return
  }

  // Keep the completed one-line items. Definitions, HTML and math can affect other blocks.
  const tail = source.slice(last.start + open.offset)
  if (!/^(?:[-*+]|[0-9]{1,9}[.)]) /.test(tail) || /[\r\0<[$]|\n\n/.test(tail)) {
    return
  }
  const text = base > 0 ? ownRetainedString(source.slice(last.start)) : source.slice(last.start)
  const items: ListItem[] = []
  for (const item of list.children.slice(0, -2)) {
    const saved = readItem(item, text)
    if (!saved) {
      return
    }
    items.push(saved)
  }
  const tree = parse(text.slice(open.offset))
  const parsed = tree.children[0]
  if (
    tree.children.length !== 1 ||
    parsed?.type !== 'list' ||
    parsed.ordered !== list.ordered ||
    parsed.spread ||
    parsed.children[0]?.data?.hProperties?.value !== previousItem?.data?.hProperties?.value ||
    parsed.position?.end.offset === undefined ||
    parsed.children.some((item) => item.children.some((node) => node.type !== 'paragraph'))
  ) {
    return
  }

  shiftMarkdownPositions(parsed, -open.offset, 1 - open.line)
  for (const item of parsed.children) {
    items.push(item)
  }
  const updated = {
    ...list,
    children: items,
    position: { start: list.position.start, end: parsed.position.end }
  }
  const block: MarkdownBlock = {
    ...last,
    text,
    ...(math ? { end: last.start + parsed.position.end.offset } : {}),
    tree: { type: 'root', children: [updated] }
  }
  return { ...previous, source, blocks: [...previous.blocks.slice(0, -1), block] }
}
