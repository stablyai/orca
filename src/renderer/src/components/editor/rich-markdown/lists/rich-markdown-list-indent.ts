import type { Command, Editor } from '@tiptap/react'
import { Fragment, type Attrs, type Node as ProseMirrorNode } from '@tiptap/pm/model'
import { TextSelection, type Transaction } from '@tiptap/pm/state'
import {
  continueChecklistNumbers,
  readOrderedTaskListAttrs
} from './rich-markdown-ordered-task-list'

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
function resolveListItemContext(editor: Editor): ListItemContext | null {
  const { $from } = editor.state.selection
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

const isNumberedList = (node: ProseMirrorNode): boolean =>
  node.type.name === 'orderedList' || readOrderedTaskListAttrs(node.attrs).ordered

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
      } else {
        continueChecklistNumbers(tr, nestedListPos)
      }
    }
    return true
  }

export function indentRichMarkdownListItem(editor: Editor): boolean {
  const context = resolveListItemContext(editor)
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
  const context = resolveListItemContext(editor)
  if (!context) {
    return false
  }
  // Retype mixed items before lifting or schema-list lifts them out of their list and drops the marker.
  if (context.parentItemType && context.parentItemType !== context.itemType) {
    splitListBeforeCursorItem(editor)
    retypeListAtCursor(editor, context.parentItemType)
    return editor.commands.liftListItem(context.parentItemType)
  }
  return editor.commands.liftListItem(context.itemType)
}

/** Split out lifted items before whole-list retyping so remaining siblings retain their markers. */
function splitListBeforeCursorItem(editor: Editor): void {
  const context = resolveListItemContext(editor)
  if (!context) {
    return
  }
  const { state } = editor
  const { $from } = state.selection
  const index = $from.index(context.itemDepth - 1)
  if (index === 0) {
    return
  }
  const list = $from.node(context.itemDepth - 1)
  editor.view.dispatch(
    state.tr.split($from.before(context.itemDepth), 1, [
      { type: list.type, attrs: withShiftedStart(list.attrs, index) }
    ])
  )
}

/** Keep ordered-list numbering when a list is split or its tail is moved. */
function withShiftedStart(attrs: Attrs, offset: number): Attrs {
  return typeof attrs.start === 'number' ? { ...attrs, start: attrs.start + offset } : attrs
}

function retypeListAtCursor(editor: Editor, target: ListItemTypeName): void {
  const context = resolveListItemContext(editor)
  if (!context) {
    return
  }
  const { state } = editor
  const { from, to } = state.selection
  const listPos = state.selection.$from.before(context.itemDepth - 1)
  const list = state.doc.nodeAt(listPos)
  if (!list) {
    return
  }

  // Replace the subtree atomically because separately retyping list/items creates schema-invalid intermediate states.
  const itemType = state.schema.nodes[target]
  const range = state.selection.$from.blockRange(state.selection.$to, (node) => node === list)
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
  const retyped = state.schema.nodes[LIST_TYPE_FOR_ITEM[target]].create(
    null,
    Fragment.from(items),
    list.marks
  )
  const tr = state.tr.replaceWith(listPos, listPos + list.nodeSize, retyped)
  // Retyping replaces the subtree; keep the selected text instead of the replacement cursor.
  tr.setSelection(TextSelection.create(tr.doc, from, to))
  if (target === 'listItem' && readOrderedTaskListAttrs(list.attrs).ordered) {
    insertTaskMarkers(tr, listPos, list.children.slice(0, selectedEnd))
  }
  editor.view.dispatch(tr)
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
    if (!attrs.checked && childCount === 1 && firstChild?.content.size === 0) {
      continue
    }
    const marker = tr.doc.type.schema.text(attrs.checked ? '[x] ' : '[ ] ')
    // Not insertText: it collapses a selection that ends where the marker goes, and only that item would be lifted.
    tr.insert(starts[index], marker)
  }
}
