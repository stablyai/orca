/// <reference types="remark-math" />

import type {
  BlockContent,
  DefinitionContent,
  FootnoteReference,
  Image,
  Link,
  ListItem,
  Nodes,
  PhrasingContent
} from 'mdast'
import { gfmToMarkdown } from 'mdast-util-gfm'
import { defaultHandlers, toMarkdown, type Options } from 'mdast-util-to-markdown'
import { yieldToEventLoop } from '#shared/concurrency/event-loop-yield'
import { formatFileLinkLocation } from '#shared/file-links/file-link-location'
import {
  NATIVE_CHAT_FILE_HREF_PREFIX,
  routeNativeChatHref
} from '#shared/native-chat/file-access/native-chat-href-routing'

const PHRASING_TYPES = new Set([
  'text',
  'strong',
  'emphasis',
  'delete',
  'inlineCode',
  'inlineMath',
  'break',
  'link',
  'image',
  'footnoteReference'
])

const FLOW_TYPES = new Set([
  'paragraph',
  'heading',
  'blockquote',
  'list',
  'code',
  'table',
  'thematicBreak',
  'footnoteDefinition'
])

export type FlowContent = BlockContent | DefinitionContent

const FOOTNOTE_HREF = /^#user-content-fn(?:ref)?-/
export const FOOTNOTE_BACK_SELECTOR = 'a[href^="#user-content-fnref-"]'

declare module 'mdast' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging requires interface
  interface ListItemData {
    /** The number the chat shows, which need not follow the item before. */
    number?: number
  }
}

const GFM = gfmToMarkdown()
const writeListItem =
  GFM.extensions?.find((extension) => extension.handlers?.listItem)?.handlers?.listItem ??
  defaultHandlers.listItem

const MARKDOWN_OPTIONS: Options = {
  bullet: '-',
  rule: '-',
  extensions: [GFM],
  handlers: {
    link: (node: Link, parent, state, info) =>
      isBareUrl(node)
        ? node.url
        : withPlainUrl(node, (link) => defaultHandlers.link(link, parent, state, info)),
    image: (node: Image, parent, state, info) =>
      withPlainUrl(node, (image) => defaultHandlers.image(image, parent, state, info)),
    // The default counts up from the list's start, so each item is written as a list of its own.
    listItem: (node: ListItem, parent, state, info) =>
      writeListItem(
        node,
        parent?.type === 'list' && parent.ordered
          ? { ...parent, start: node.data?.number ?? parent.start, children: [node] }
          : parent,
        state,
        info
      ),
    // The default escapes `_` here but not in the definition, which would unlink the two.
    footnoteReference: (node: FootnoteReference) => `[^${node.identifier}]`,
    // Already Markdown source, delimiters included.
    inlineMath: (node: { value: string }) => node.value,
    // The chat draws a source newline as a break, so a break goes back to one.
    break: (_node, _parent, state) =>
      state.stack.includes('tableCell') ? '<br>' : state.stack.includes('headingAtx') ? ' ' : '\n',
    // These cannot become markup, so escaping them only garbles identifiers, versions and paths:
    // an underscore inside a word, an `@` (real addresses are links), a `~` with no partner,
    // an `&` that starts no character reference.
    text: (node, parent, state, info) =>
      defaultHandlers
        .text(node, parent, state, info)
        .replace(/(?<=[\p{L}\p{N}])\\_(?=[\p{L}\p{N}])/gu, '_')
        .replace(/(?<!\\)\\@/g, '@')
        .replace(/(?<!\\)\\&(?!#?[\da-z]+;)/gi, '&')
        .replace(/(?<!\\)\\~/g, node.value.split('~').length === 2 ? '~' : '\\~')
  }
}

/** Writes one block per task, so a very long selection does not hold up the window. */
export async function selectionMarkdownSource(children: readonly FlowContent[]): Promise<string> {
  const blocks: string[] = []
  let pending: FlowContent[] = []
  for (const [index, child] of children.entries()) {
    pending.push(child)
    // Adjacent lists are written together: their markers alternate to keep them apart.
    if (child.type === 'list' && children[index + 1]?.type === 'list') {
      continue
    }
    blocks.push(
      toMarkdown({ type: 'root', children: pending }, MARKDOWN_OPTIONS).replace(/\n$/, '')
    )
    pending = []
    await yieldToEventLoop()
  }
  return blocks.join('\n\n').trimEnd()
}

/** A chat link's authored form; links the chat made itself (a detected path) go back to their words. */
export function linkNodes(href: string | null, children: PhrasingContent[]): PhrasingContent[] {
  if (href && FOOTNOTE_HREF.test(href)) {
    const identifier = footnoteIdentifier(href)
    // A definition's own link back to the text is drawn by the renderer, not authored.
    return href.startsWith('#user-content-fnref-') || !identifier
      ? []
      : [{ type: 'footnoteReference', identifier }]
  }
  const route = routeNativeChatHref(href)
  if (!href || route.kind === 'none' || !children.length) {
    return children
  }
  if (route.kind === 'web' || !href.startsWith('#')) {
    return [{ type: 'link', url: href, children }]
  }
  const path = formatFileLinkLocation(route)
  const label = plainText(children)
  // The label may keep the chat folder's name, which the detected path drops.
  const detected =
    href.startsWith(NATIVE_CHAT_FILE_HREF_PREFIX) && (label === path || label.endsWith(`/${path}`))
  return detected ? children : [{ type: 'link', url: path, children }]
}

/** An image as written, whether it is loaded, waiting for approval or not drawn yet. */
export function imageNodes(src: string, alt: string): PhrasingContent[] {
  const route = src.startsWith('#') ? routeNativeChatHref(src) : null
  if (route?.kind !== 'file') {
    return [{ type: 'image', url: src, alt }]
  }
  // Without alt text it is the preview the chat adds under a link to an image file.
  return alt ? [{ type: 'image', url: route.pathText, alt }] : []
}

export function footnoteIdentifier(href: string | null): string {
  const identifier = (href ?? '').replace(FOOTNOTE_HREF, '')
  try {
    return decodeURIComponent(identifier)
  } catch {
    return identifier
  }
}

export function markNodes(
  type: 'strong' | 'emphasis' | 'delete',
  children: PhrasingContent[]
): PhrasingContent[] {
  const inner = trimLines(children)
  if (!inner.length) {
    return children
  }
  // `**bold **` is not bold, so spaces at a mark's edges move outside it.
  const first = children[0]
  const last = children.at(-1)
  const space: PhrasingContent = { type: 'text', value: ' ' }
  return [
    ...(first?.type === 'text' && first.value.startsWith(' ') ? [space] : []),
    { type, children: inner },
    ...(last?.type === 'text' && last.value.endsWith(' ') ? [space] : [])
  ]
}

/** Writes the address without backslashes when it is valid as it is, so it still works pasted alone. */
function withPlainUrl<T extends Link | Image>(node: T, write: (node: T) => string): string {
  const plain =
    /^(?:[^\s<>\\|`&()]|&(?!#?[\da-z]+;)|\([^\s<>\\|`&()]*\))+$/i.test(node.url) && !node.title
  return plain ? `${write({ ...node, url: '' }).slice(0, -1)}${node.url})` : write(node)
}

function isBareUrl({ url, children }: Link): boolean {
  const label = plainText(children)
  return (
    children.every((child) => child.type === 'text') &&
    (url === label || url === `http://${label}` || url === `mailto:${label}`)
  )
}

function plainText(nodes: readonly PhrasingContent[]): string {
  return nodes
    .map((node) =>
      'value' in node ? node.value : 'children' in node ? plainText(node.children) : ''
    )
    .join('')
}

function isPhrasing(node: Nodes): node is PhrasingContent {
  return PHRASING_TYPES.has(node.type)
}

function isFlow(node: Nodes): node is FlowContent {
  return FLOW_TYPES.has(node.type)
}

/** Loose inline runs become paragraphs; blank ones are the whitespace between blocks. */
export function toFlow(nodes: readonly Nodes[]): FlowContent[] {
  const flow: FlowContent[] = []
  let run: PhrasingContent[] = []
  const endRun = (): void => {
    const children = trimLines(run)
    if (children.length) {
      flow.push({ type: 'paragraph', children })
    }
    run = []
  }
  for (const node of nodes) {
    if (isPhrasing(node)) {
      run.push(node)
    } else if (isFlow(node)) {
      endRun()
      flow.push(node)
    }
  }
  endRun()
  return flow
}

export function toPhrasing(nodes: readonly Nodes[]): PhrasingContent[] {
  return nodes.flatMap((node) =>
    isPhrasing(node) ? [node] : 'children' in node ? toPhrasing(node.children) : []
  )
}

/** Joins split text (the word fade draws a span per word) and drops spaces at line edges, as CSS does. */
export function trimLines(nodes: readonly PhrasingContent[]): PhrasingContent[] {
  const joined: PhrasingContent[] = []
  for (const node of nodes) {
    const last = joined.at(-1)
    if (node.type === 'text' && last?.type === 'text') {
      joined[joined.length - 1] = {
        type: 'text',
        value: (last.value + node.value).replace(/ {2,}/g, ' ')
      }
    } else {
      joined.push(node)
    }
  }
  const trimmed = joined.flatMap((node, index): PhrasingContent[] => {
    if (node.type !== 'text') {
      return [node]
    }
    const before = joined[index - 1]
    const after = joined[index + 1]
    let value = node.value
    if (!before || before.type === 'break') {
      value = value.replace(/^ /, '')
    }
    if (!after || after.type === 'break') {
      value = value.replace(/ $/, '')
    }
    return value ? [{ type: 'text', value }] : []
  })
  const first = trimmed.findIndex((node) => node.type !== 'break')
  const last = trimmed.findLastIndex((node) => node.type !== 'break')
  return first === -1 ? [] : trimmed.slice(first, last + 1)
}
