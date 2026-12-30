import { isPlainRecord } from '../../../validation/plain-record'
import type { ModPaneInline } from './mod-pane-tree-model'
import { readTextStyle, text } from './mod-pane-tree-props'

export const MAX_DEPTH = 32
/** `client` names the plugin whose mini-app drew the tree, whose handles stay in its frame. */
export type Budget = { nodes: number; engine: boolean; client: string | null }
export type WireNode = {
  type: string
  props: Record<string, unknown>
  children: unknown[]
  press: unknown
  client: unknown
}

export function readWireNode(value: unknown, client: string | null = null): WireNode | null {
  if (!isPlainRecord(value) || typeof value.type !== 'string') {
    return null
  }
  return {
    type: value.type,
    props: {
      ...(isPlainRecord(value.props) ? value.props : {}),
      ...(isPlainRecord(value.hover) ? { hover: value.hover } : {})
    },
    children: Array.isArray(value.children) ? value.children : [],
    press: client === null ? value.press : { plugin: client, handle: value.held },
    client: value.client
  }
}

/** Only http(s) addresses are opened; anything else (javascript:, file:, data:) draws as text. */
export function modPaneLinkHref(value: unknown): string | null {
  // A pattern, not `URL`: the phone app shares this, and older iPhones have no `URL.canParse`.
  return typeof value === 'string' &&
    value.length <= 2048 &&
    /^https?:\/\/[^\s/?#]\S*$/i.test(value)
    ? value
    : null
}

/** What a pane's Markdown keeps of an address: an http(s) link, and no file, relative or image
 *  address the chat's own replies may use. */
export function modPaneMarkdownUrlTransform(value: string, key: string): string {
  return key === 'href' ? (modPaneLinkHref(value) ?? '') : ''
}

export function readInlines(
  children: unknown[],
  depth: number,
  budget: Budget,
  parentId: string
): ModPaneInline[] {
  const inlines: ModPaneInline[] = []
  for (const [index, child] of children.entries()) {
    if (budget.nodes <= 0 || depth > MAX_DEPTH) {
      break
    }
    budget.nodes -= 1
    const id = `${parentId}.${index}`
    if (typeof child === 'string' || typeof child === 'number') {
      inlines.push({ id, kind: 'string', text: String(child) })
      continue
    }
    const node = readWireNode(child)
    if (node?.type === 'Text') {
      inlines.push({
        id,
        kind: 'text',
        style: readTextStyle(node.props),
        children: readInlines(node.children, depth + 1, budget, id)
      })
    } else if (node?.type === 'Link') {
      inlines.push(readLink(node, depth, budget, id))
    }
  }
  return inlines
}

export function readLink(node: WireNode, depth: number, budget: Budget, id: string): ModPaneInline {
  const href = text(node.props.href)
  const children = readInlines(node.children, depth + 1, budget, id)
  const label = text(node.props.label) ?? href ?? ''
  return {
    id,
    kind: 'link',
    href: modPaneLinkHref(href),
    children: children.length > 0 ? children : [{ id: `${id}.0`, kind: 'string', text: label }]
  }
}
