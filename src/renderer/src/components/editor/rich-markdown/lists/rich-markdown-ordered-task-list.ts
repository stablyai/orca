import {
  findParentNode,
  type CommandProps,
  type MarkdownLexerConfiguration,
  type MarkdownToken
} from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'

export type OrderedTaskListAttrs = {
  ordered: boolean
  start: number
  delimiter: '.' | ')'
}

// GFM task marker at the start of an item: `[ ]`, `[x]` or `[X]`, then whitespace, which can be the
// line break before the text. A bare marker also counts, so an empty task added in the editor is still a task when the file is reopened.
const taskMarker = /^\[([ xX])\](?:[ \t\n]+|$)/
const numberedMarker = /^\s*\d+([.)])/
const LIST_NODE_NAMES = new Set(['bulletList', 'orderedList', 'taskList'])

/** Numbering of a task list node, with defaults for a bullet checklist or missing attributes. */
export function readOrderedTaskListAttrs(attrs: unknown): OrderedTaskListAttrs {
  const source: { ordered?: unknown; start?: unknown; delimiter?: unknown } =
    typeof attrs === 'object' && attrs !== null ? attrs : {}
  return {
    ordered: source.ordered === true,
    start: typeof source.start === 'number' && Number.isFinite(source.start) ? source.start : 1,
    delimiter: source.delimiter === ')' ? ')' : '.'
  }
}

/** Joining a bullet checklist and a numbered one would drop the numbers of the second. */
export function areJoinableLists(
  before: ProseMirrorNode | null,
  after: ProseMirrorNode | null
): boolean {
  return before?.type === after?.type && before?.attrs.ordered === after?.attrs.ordered
}

function orderedTaskItemToken(
  item: MarkdownToken,
  lexer: MarkdownLexerConfiguration
): MarkdownToken | null {
  const [first, ...rest] = item.tokens ?? []
  const text =
    first?.type === 'paragraph' || first?.type === 'text' ? (first.text ?? first.raw) : undefined
  const marker = typeof text === 'string' ? taskMarker.exec(text) : null
  if (typeof text !== 'string' || !marker) {
    return null
  }
  // Continuation indent is not part of the text; Tiptap leaves part of it on each line.
  const main = text.slice(marker[0].length).replace(/\n[ \t]+/g, '\n')
  return {
    type: 'taskItem',
    raw: item.raw ?? '',
    checked: marker[1] !== ' ',
    text: main,
    tokens: lexer.inlineTokens(main),
    // Under a bullet or in a lazy quote, Marked reads an item's paragraphs as text blocks.
    nestedTokens: rest.map((child) =>
      child.type === 'text' ? { ...child, type: 'paragraph' } : child
    )
  }
}

/**
 * GFM lets an ordered list item be a task (`1. [ ] text`). When every item of an ordered list is
 * one, hand it over as a task list that carries its numbering, so each list still holds a single
 * item type. A list that mixes tasks with plain items stays an ordered list.
 */
export function orderedTaskListToken(
  token: MarkdownToken,
  lexer: MarkdownLexerConfiguration
): MarkdownToken {
  if (token.type !== 'list' || !token.ordered || !token.items?.length) {
    return token
  }
  // The ordered list tokenizer builds nested ordered lists itself, so they arrive inside the items.
  for (const item of token.items) {
    item.tokens = item.tokens?.map((child) => orderedTaskListToken(child, lexer))
  }
  const delimiter = numberedMarker.exec(token.items[0].raw ?? token.raw ?? '')?.[1]
  if (!delimiter) {
    return token
  }
  const items: MarkdownToken[] = []
  for (const item of token.items) {
    const taskItem = orderedTaskItemToken(item, lexer)
    if (!taskItem) {
      return token
    }
    items.push(taskItem)
  }
  return {
    type: 'taskList',
    raw: token.raw,
    items,
    ordered: true,
    start: typeof token.start === 'number' && Number.isFinite(token.start) ? token.start : 1,
    delimiter
  }
}

/**
 * Switch the numbering of the checklist at the cursor and keep its ticks. Returns false outside a
 * checklist, or when the checklist already has the requested numbering, so the stock list toggle
 * runs instead.
 */
export function setTaskListNumbering(
  { state, tr, dispatch }: CommandProps,
  ordered: 'toggle' | false
): boolean {
  const list = findParentNode((node) => LIST_NODE_NAMES.has(node.type.name))(state.selection)
  if (!list || list.node.type.name !== 'taskList') {
    return false
  }
  const current = readOrderedTaskListAttrs(list.node.attrs)
  const next = ordered === 'toggle' ? !current.ordered : ordered
  if (next === current.ordered) {
    return false
  }
  if (dispatch) {
    tr.setNodeMarkup(list.pos, undefined, { ...list.node.attrs, ordered: next, start: 1 })
  }
  return true
}
