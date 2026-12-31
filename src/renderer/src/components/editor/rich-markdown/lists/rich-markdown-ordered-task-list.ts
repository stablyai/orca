import {
  findParentNode,
  type CommandProps,
  type MarkdownLexerConfiguration,
  type MarkdownToken
} from '@tiptap/core'
import { Fragment, type Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'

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
  const source: { type?: unknown; start?: unknown; delimiter?: unknown } =
    typeof attrs === 'object' && attrs !== null ? attrs : {}
  return {
    ordered: source.type === 'ordered',
    start: typeof source.start === 'number' && Number.isFinite(source.start) ? source.start : 1,
    delimiter: source.delimiter === ')' ? ')' : '.'
  }
}

/** Joining a bullet checklist and a numbered one would drop the numbers of the second. */
export function areJoinableLists(
  before: ProseMirrorNode | null,
  after: ProseMirrorNode | null
): boolean {
  return (
    before?.type === after?.type &&
    readOrderedTaskListAttrs(before?.attrs).ordered ===
      readOrderedTaskListAttrs(after?.attrs).ordered
  )
}

/** A plain numbered list right after a numbered checklist continues its numbers, as one list would. */
export function continueChecklistNumbers(tr: Transaction, listPos: number): void {
  const { nodeBefore, nodeAfter } = tr.doc.resolve(listPos)
  const { ordered, start } = readOrderedTaskListAttrs(nodeBefore?.attrs)
  if (nodeBefore && ordered && nodeAfter?.type.name === 'orderedList') {
    tr.setNodeAttribute(listPos, 'start', start + nodeBefore.childCount)
  }
}

/** Tiptap rebuilds nested items without attributes when it converts a list, but reuses their paragraphs. */
export function keepTicks({ state, tr, dispatch }: CommandProps, convert: () => boolean): boolean {
  const list = findParentNode((node) => LIST_NODE_NAMES.has(node.type.name))(state.selection)
  const tickedTexts = new Set<ProseMirrorNode | null>()
  const root = list?.node ?? tr.doc
  root.descendants((node) => {
    if (node.type.name === 'taskItem' && node.attrs.checked) {
      tickedTexts.add(node.firstChild)
    }
  })
  if (!convert()) {
    return false
  }
  if (dispatch && tickedTexts.size > 0) {
    tr.doc.descendants((node, pos) => {
      if (
        node.type.name === 'taskItem' &&
        !node.attrs.checked &&
        tickedTexts.has(node.firstChild)
      ) {
        tr.setNodeAttribute(pos, 'checked', true)
      }
    })
  }
  return true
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
    numbering: {
      type: 'ordered',
      start: typeof token.start === 'number' && Number.isFinite(token.start) ? token.start : 1,
      delimiter
    }
  }
}

/**
 * A numbered list whose items all start with `[ ] ` as text reopens as a checklist. Read it as that
 * text again wherever `shown` still has the plain list, so both can be compared.
 */
export function withNumberedTasksAsText(
  reopened: ProseMirrorNode,
  shown: ProseMirrorNode
): ProseMirrorNode {
  if (reopened.isTextblock || reopened.childCount !== shown.childCount) {
    return reopened
  }
  const children = reopened.children.map((child, index) =>
    withNumberedTasksAsText(child, shown.child(index))
  )
  if (
    shown.type.name !== 'orderedList' ||
    !readOrderedTaskListAttrs(reopened.attrs).ordered ||
    reopened.attrs.start !== shown.attrs.start
  ) {
    return reopened.copy(Fragment.from(children))
  }
  const items = children.map((task, index) => {
    const item = shown.child(index)
    const shownText = item.firstChild?.textContent ?? ''
    const marker = taskMarker.exec(shownText.trimStart())
    const text = task.firstChild
    if (!marker || !text || (marker[1] !== ' ') !== task.attrs.checked) {
      return task
    }
    // As typed: a task keeps neither `[X]` nor extra spaces.
    const typed = shownText.slice(0, shownText.indexOf('[') + marker[0].length)
    const markerText = shown.type.schema.text(typed)
    const paragraph = text.copy(Fragment.from([markerText, ...text.content.content]))
    return item.type.create(item.attrs, task.content.replaceChild(0, paragraph))
  })
  return shown.type.create(shown.attrs, items)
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
    tr.setNodeMarkup(list.pos, undefined, {
      ...list.node.attrs,
      type: next ? 'ordered' : null,
      start: 1
    })
  }
  return true
}
