import {
  findParentNode,
  type CommandProps,
  type MarkdownLexerConfiguration,
  type MarkdownToken
} from '@tiptap/core'
import { Fragment, type Node as ProseMirrorNode } from '@tiptap/pm/model'
import { taskAttributes, taskSymbol } from './rich-markdown-task-state'
import { AllSelection, type Transaction } from '@tiptap/pm/state'

export type OrderedTaskListAttrs = {
  ordered: boolean
  start: number
  delimiter: '.' | ')'
}

// Task marker at the start of an item, followed by whitespace, which can be the
// line break before the text. A bare marker also counts, so an empty task added in the editor is still a task when the file is reopened.
const taskMarker = /^\[([ xX/-])\](?:[ \t\n]+|$)/
const numberedMarker = /^\s*\d+([.)])/
export const LIST_NODE_NAMES = new Set(['bulletList', 'orderedList', 'taskList'])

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

export function isNumberedList(node: ProseMirrorNode | null): boolean {
  return node?.type.name === 'orderedList' || readOrderedTaskListAttrs(node?.attrs).ordered
}

/** A numbered list and a numbered checklist next to each other count on, as one list would. */
export function continueListNumbers(tr: Transaction, listPos: number): void {
  const { nodeBefore, nodeAfter } = tr.doc.resolve(listPos)
  if (
    nodeBefore &&
    nodeBefore.type !== nodeAfter?.type &&
    isNumberedList(nodeBefore) &&
    isNumberedList(nodeAfter)
  ) {
    const { start } = readOrderedTaskListAttrs(nodeBefore.attrs)
    tr.setNodeAttribute(listPos, 'start', start + nodeBefore.childCount)
  }
}

/** Two lists of one kind would be saved as two, each with its own numbers. */
export function joinListsAt(tr: Transaction, pos: number): void {
  const { nodeBefore, nodeAfter } = tr.doc.resolve(pos)
  if (
    !nodeBefore ||
    !LIST_NODE_NAMES.has(nodeBefore.type.name) ||
    !areJoinableLists(nodeBefore, nodeAfter)
  ) {
    continueListNumbers(tr, pos)
    return
  }
  tr.join(pos)
}

/** Tiptap rebuilds nested items without attributes when it converts a list, but reuses their paragraphs. */
export function keepTicks({ state, tr, dispatch }: CommandProps, convert: () => boolean): boolean {
  const list = findParentNode((node) => LIST_NODE_NAMES.has(node.type.name))(state.selection)
  const tickedTexts = new Map<ProseMirrorNode | null, string>()
  const root = list?.node ?? tr.doc
  root.descendants((node) => {
    if (node.type.name === 'taskItem' && (node.attrs.checked || node.attrs.taskMarker)) {
      tickedTexts.set(node.firstChild, taskSymbol(node.attrs))
    }
  })
  if (!convert()) {
    return false
  }
  if (dispatch && tickedTexts.size > 0) {
    tr.doc.descendants((node, pos) => {
      const symbol = tickedTexts.get(node.firstChild)
      if (node.type.name === 'taskItem' && symbol && taskSymbol(node.attrs) !== symbol) {
        tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...taskAttributes(symbol) })
      }
    })
  }
  return true
}

/** A numbered task that becomes a plain list item keeps its marker as text. */
export function keepNumberedTaskMarkers(
  { tr, dispatch }: CommandProps,
  convert: () => boolean
): boolean {
  const markers = new Map<ProseMirrorNode, string>()
  // The toggle converts whole lists, so it also reaches tasks outside the selection.
  tr.doc.descendants((node, _pos, parent) => {
    const text = node.firstChild
    if (
      node.type.name !== 'taskItem' ||
      !text ||
      !readOrderedTaskListAttrs(parent?.attrs).ordered
    ) {
      return
    }
    // A new empty task holds nothing to keep.
    if (
      node.attrs.checked ||
      node.attrs.taskMarker ||
      node.childCount > 1 ||
      text.content.size > 0
    ) {
      markers.set(text, `[${taskSymbol(node.attrs)}] `)
    }
  })
  if (!convert()) {
    return false
  }
  if (dispatch && markers.size > 0) {
    const inserts: { pos: number; marker: string }[] = []
    tr.doc.descendants((node, pos, parent) => {
      const marker = markers.get(node)
      if (marker && parent?.type.name !== 'taskItem') {
        inserts.push({ pos: pos + 1, marker })
      }
    })
    // Back to front, so an insert does not move the positions still to come.
    for (const { pos, marker } of inserts.toReversed()) {
      tr.insert(pos, tr.doc.type.schema.text(marker))
    }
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
    ...taskAttributes(marker[1]),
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

function withMarkerText(text: ProseMirrorNode, symbol: string, from = 0): ProseMirrorNode {
  const marker = text.type.schema.text(`[${symbol}] `)
  return text.copy(Fragment.from([marker, ...text.content.cut(from).content]))
}

/** Writes a typed marker as a saved task has it: a task keeps neither `[X]` nor extra spaces. */
function withSavedMarker(item: ProseMirrorNode): ProseMirrorNode {
  const text = item.firstChild
  const typed = text?.firstChild
  // A marker in bold or code is not a task marker.
  if (!text || !typed?.text || typed.marks.length > 0) {
    return item
  }
  const trimmed = typed.text.trimStart()
  const marker = taskMarker.exec(trimmed)
  if (!marker) {
    return item
  }
  const end = typed.text.length - trimmed.length + marker[0].length
  return item.copy(item.content.replaceChild(0, withMarkerText(text, marker[1].toLowerCase(), end)))
}

/**
 * Markdown reads a numbered checklist and the numbered list that continues it as one list, with the
 * task markers as text. Put a tree into that form, so what is shown and what reopens can be compared.
 */
export function withNumberedTasksAsText(node: ProseMirrorNode): ProseMirrorNode {
  if (node.isTextblock || node.isLeaf) {
    return node
  }
  const { orderedList, listItem } = node.type.schema.nodes
  const children: ProseMirrorNode[] = []
  for (const original of node.children) {
    let child = withNumberedTasksAsText(original)
    const { ordered, start } = readOrderedTaskListAttrs(child.attrs)
    if (ordered) {
      const items = child.children.map((task) =>
        listItem.create(
          null,
          task.firstChild
            ? task.content.replaceChild(0, withMarkerText(task.firstChild, taskSymbol(task.attrs)))
            : null
        )
      )
      child = orderedList.create({ start }, items)
    } else if (child.type === orderedList) {
      child = child.copy(Fragment.from(child.children.map(withSavedMarker)))
    }
    const previous = children.at(-1)
    if (
      previous?.type === orderedList &&
      child.type === orderedList &&
      child.attrs.start === previous.attrs.start + previous.childCount
    ) {
      children[children.length - 1] = previous.copy(previous.content.append(child.content))
    } else {
      children.push(child)
    }
  }
  return node.copy(Fragment.from(children))
}

/**
 * Switch the numbering of the checklist at the cursor and keep its ticks. Returns false outside a
 * checklist, past its end, or when it already has the requested numbering, so the stock list
 * toggle runs instead.
 */
export function setTaskListNumbering(
  { state, tr, dispatch }: CommandProps,
  ordered: 'toggle' | false
): boolean {
  const { doc, selection } = state
  // Select All starts outside the list, so a checklist that is the whole document counts as selected.
  const wholeList =
    selection instanceof AllSelection && doc.childCount === 1 && doc.firstChild
      ? { node: doc.firstChild, pos: 0 }
      : undefined
  const list = wholeList ?? findParentNode((node) => LIST_NODE_NAMES.has(node.type.name))(selection)
  // Text selected past the checklist needs the stock toggle, which converts every selected block.
  const isPastList = !wholeList && selection.$from.blockRange(selection.$to)?.depth === 0
  if (!list || list.node.type.name !== 'taskList' || isPastList) {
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
    joinListsAt(tr, list.pos)
    const joined = findParentNode((node) => node.type === list.node.type)(tr.selection)
    if (joined) {
      joinListsAt(tr, joined.pos + joined.node.nodeSize)
    }
  }
  return true
}
