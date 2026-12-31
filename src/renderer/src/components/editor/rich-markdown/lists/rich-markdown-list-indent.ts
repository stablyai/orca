import type { Command, Editor } from '@tiptap/react'
import { Fragment, type Attrs, type Node as ProseMirrorNode } from '@tiptap/pm/model'
import { liftListItem } from '@tiptap/pm/schema-list'
import { EditorState, TextSelection, type Selection, type Transaction } from '@tiptap/pm/state'
import {
  continueListNumbers,
  isNumberedList,
  readOrderedTaskListAttrs
} from './rich-markdown-ordered-task-list'
import { taskSymbol } from './rich-markdown-task-state'

type ListItemTypeName = 'listItem' | 'taskItem'

const LIST_TYPE_FOR_ITEM: Record<ListItemTypeName, string> = {
  listItem: 'bulletList',
  taskItem: 'taskList'
}

function isListItemType(name: string): name is ListItemTypeName {
  return name === 'listItem' || name === 'taskItem'
}

type ListItemContext = {
  /** Closest list item at the cursor. */
  itemType: ListItemTypeName
  itemDepth: number
  /** List item enclosing that one, when the cursor sits in a nested list. */
  parentItemType: ListItemTypeName | null
}

/** Resolve the nearest list/task item; trying one type first can act on an ancestor and corrupt mixed nesting. */
function resolveListItemContext({ $from }: Selection): ListItemContext | null {
  let found: { itemType: ListItemTypeName; itemDepth: number } | null = null
  for (let depth = $from.depth; depth > 0; depth--) {
    const name = $from.node(depth).type.name
    if (!isListItemType(name)) {
      continue
    }
    if (!found) {
      found = { itemType: name, itemDepth: depth }
      continue
    }
    return { ...found, parentItemType: name }
  }
  return found ? { ...found, parentItemType: null } : null
}

/** Subtasks of a numbered checklist stay numbered; sinking alone would nest them as a bullet checklist. */
const sinkListItem =
  (itemType: ListItemTypeName): Command =>
  ({ commands, tr }) => {
    const { $from, $to } = tr.selection
    // The range that sinks. A selection that leaves a nested list moves items of the outer one.
    const range = $from.blockRange($to, (node) => node.firstChild?.type.name === itemType)
    const previous = range?.parent.maybeChild(range.startIndex - 1)
    if (!commands.sinkListItem(itemType)) {
      return false
    }
    if (range && previous?.lastChild?.type !== range.parent.type) {
      const nestedListPos = tr.selection.$from.before(range.depth + 2)
      if (readOrderedTaskListAttrs(range.parent.attrs).ordered) {
        tr.setNodeMarkup(nestedListPos, undefined, { ...range.parent.attrs, start: 1 })
      }
      continueListNumbers(tr, nestedListPos)
    }
    return true
  }

export function indentRichMarkdownListItem(editor: Editor): boolean {
  const context = resolveListItemContext(editor.state.selection)
  const itemType = context?.itemType ?? 'listItem'
  const { $from, $to } = editor.state.selection
  if (!context || $from.index(context.itemDepth - 1) !== 0) {
    return editor.commands.command(sinkListItem(itemType))
  }

  const depth = context.itemDepth - 1
  const range = $from.blockRange($to, isNumberedList)
  const previous = $from.node(depth - 1).maybeChild($from.index(depth - 1) - 1)
  if (range?.depth !== depth || previous?.type !== range.parent.type || !isNumberedList(previous)) {
    return editor.commands.command(sinkListItem(itemType))
  }

  // A restarted list has no previous item to sink under. Join only the selected prefix.
  return editor
    .chain()
    .command(({ tr }) => {
      if (range.endIndex < range.parent.childCount) {
        const { type, attrs } = range.parent
        tr.split(range.end, 1, [{ type, attrs: withShiftedStart(attrs, range.endIndex) }])
      }
      tr.join($from.before(depth))
      return true
    })
    .command(sinkListItem(itemType))
    .run()
}

export function outdentRichMarkdownListItem(editor: Editor): boolean {
  const context = resolveListItemContext(editor.state.selection)
  if (!context) {
    return false
  }
  // Retype mixed items before lifting or schema-list lifts them out of their list and drops the marker.
  const { parentItemType } = context
  if (parentItemType && parentItemType !== context.itemType) {
    const { $from, $to } = editor.state.selection
    // A selection that leaves the nested list lifts items of the outer one.
    if (!$from.blockRange($to, (node) => node === $from.node(context.itemDepth - 1))) {
      return editor.commands.liftListItem(parentItemType)
    }
    const { tr, schema } = editor.state
    splitListBeforeCursorItem(tr)
    retypeListAtCursor(tr, parentItemType)
    // The lift maps positions through its whole transaction, so it needs one without the steps above.
    const retyped = EditorState.create({ doc: tr.doc, selection: tr.selection })
    return liftListItem(schema.nodes[parentItemType])(retyped, (lift) => {
      lift.steps.forEach((step) => tr.step(step))
      // One transaction, so one undo restores the list.
      editor.view.dispatch(tr.scrollIntoView())
    })
  }
  return editor.commands.liftListItem(context.itemType)
}

/** Split out lifted items before whole-list retyping so remaining siblings retain their markers. */
function splitListBeforeCursorItem(tr: Transaction): void {
  const context = resolveListItemContext(tr.selection)
  if (!context) {
    return
  }
  const { $from } = tr.selection
  const index = $from.index(context.itemDepth - 1)
  if (index === 0) {
    return
  }
  const list = $from.node(context.itemDepth - 1)
  tr.split($from.before(context.itemDepth), 1, [
    { type: list.type, attrs: withShiftedStart(list.attrs, index) }
  ])
}

/** Keep ordered-list numbering when a list is split or its tail is moved. */
function withShiftedStart(attrs: Attrs, offset: number): Attrs {
  return typeof attrs.start === 'number' ? { ...attrs, start: attrs.start + offset } : attrs
}

function retypeListAtCursor(tr: Transaction, target: ListItemTypeName): void {
  const context = resolveListItemContext(tr.selection)
  if (!context) {
    return
  }
  const { $from, $to, from, to } = tr.selection
  const { nodes } = tr.doc.type.schema
  const listPos = $from.before(context.itemDepth - 1)
  const list = tr.doc.nodeAt(listPos)
  if (!list) {
    return
  }

  // Replace the subtree atomically because separately retyping list/items creates schema-invalid intermediate states.
  const itemType = nodes[target]
  const range = $from.blockRange($to, (node) => node === list)
  const selectedEnd = range?.endIndex ?? list.childCount
  const trailing = Fragment.fromArray(list.children.slice(selectedEnd))
  const items = list.children.slice(0, selectedEnd).map((item, index) => {
    const content =
      index === selectedEnd - 1 && trailing.size > 0
        ? item.content.append(
            Fragment.from(
              list.type.create(withShiftedStart(list.attrs, selectedEnd), trailing, list.marks)
            )
          )
        : item.content
    return itemType.create(null, content, item.marks)
  })
  const retyped = nodes[LIST_TYPE_FOR_ITEM[target]].create(null, Fragment.from(items), list.marks)
  tr.replaceWith(listPos, listPos + list.nodeSize, retyped)
  // Retyping replaces the subtree; keep the selected text instead of the replacement cursor.
  tr.setSelection(TextSelection.create(tr.doc, from, to))
  if (target === 'listItem' && readOrderedTaskListAttrs(list.attrs).ordered) {
    insertTaskMarkers(tr, listPos, list.children.slice(0, selectedEnd))
  }
}

/** Write `[x]` back as text: a plain ordered item has no checkbox, but the file must keep its marker. */
function insertTaskMarkers(
  tr: Transaction,
  listPos: number,
  tasks: readonly ProseMirrorNode[]
): void {
  let itemPos = listPos + 1
  const starts = tasks.map((task) => {
    const textStart = itemPos + 2
    itemPos += task.nodeSize
    return textStart
  })
  // Back to front, so an insert does not move the positions still to come.
  for (let index = tasks.length - 1; index >= 0; index--) {
    const { attrs, childCount, firstChild } = tasks[index]
    // A new empty task holds nothing to keep; its marker would end up in the text typed next.
    if (!attrs.checked && !attrs.taskMarker && childCount === 1 && firstChild?.content.size === 0) {
      continue
    }
    const marker = tr.doc.type.schema.text(`[${taskSymbol(attrs)}] `)
    // Not insertText: it collapses a selection that ends where the marker goes, and only that item would be lifted.
    tr.insert(starts[index], marker)
  }
}
