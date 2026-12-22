import type { Editor } from '@tiptap/react'
import { StepMap } from '@tiptap/pm/transform'
import { Fragment, Slice, type Attrs, type Node } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'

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

export function indentRichMarkdownListItem(editor: Editor): boolean {
  return editor.commands.sinkListItem(resolveListItemContext(editor)?.itemType ?? 'listItem')
}

export function outdentRichMarkdownListItem(editor: Editor): boolean {
  const context = resolveListItemContext(editor)
  if (!context) {
    return false
  }
  if (!context.parentItemType && liftWrappedItems(editor, context.itemDepth)) {
    return true
  }
  // Retype mixed items before lifting or schema-list lifts them out of their list and drops the marker.
  if (context.parentItemType && context.parentItemType !== context.itemType) {
    splitListBeforeCursorItem(editor)
    retypeListAtCursor(editor, context.parentItemType)
    return editor.commands.liftListItem(context.parentItemType)
  }
  return editor.commands.liftListItem(context.itemType)
}

// A leading block's wrapper belongs only in a list item. Remove both boundaries in one edit.
function liftWrappedItems(editor: Editor, depth: number): boolean {
  const { selection, tr } = editor.state
  const { $from, $to } = selection
  const list = $from.node(depth - 1)
  const range = $from.blockRange($to, (node) => node === list)
  if (!range) {
    return false
  }
  const { startIndex, endIndex } = range
  const items = list.children.slice(startIndex, endIndex)
  if (!items.some((item) => item.firstChild?.type.name === 'listLeadingBlock')) {
    return false
  }
  const listPos = $from.before(depth - 1)
  const blocks: Node[] = []
  const boundaries: number[] = []
  if (startIndex) {
    blocks.push(list.copy(Fragment.empty))
  } else {
    boundaries.push(listPos, 1, 0)
  }
  let pos = range.start
  const tail = endIndex < list.childCount
  for (const item of items) {
    // A remaining sibling list reuses the adjacent item's opening or closing boundary.
    boundaries.push(pos, 1, startIndex && pos === range.start ? 1 : 0)
    const first = item.firstChild
    if (first?.type.name === 'listLeadingBlock') {
      blocks.push(...first.children, ...item.children.slice(1))
      boundaries.push(pos + 1, 1, 0, pos + first.nodeSize, 1, 0)
    } else {
      blocks.push(...item.children)
    }
    pos += item.nodeSize
    boundaries.push(pos - 1, 1, tail && pos === range.end ? 1 : 0)
  }
  if (tail) {
    blocks.push(list.type.create(withShiftedStart(list.attrs, endIndex), null, list.marks))
  } else {
    boundaries.push(range.end, 1, 0)
  }
  const content = Fragment.fromArray(blocks)
  const parentIndex = $from.index(depth - 2)
  if (!$from.node(depth - 2).canReplace(parentIndex, parentIndex + 1, content)) {
    return false
  }
  tr.replace(
    startIndex ? range.start : listPos,
    tail ? range.end : range.end + 1,
    new Slice(content, startIndex ? 1 : 0, tail ? 1 : 0)
  )
  tr.setSelection(selection.map(tr.doc, new StepMap(boundaries)))
  editor.view.dispatch(tr.scrollIntoView())
  return true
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
  const { anchor, head } = state.selection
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
  tr.setSelection(TextSelection.create(tr.doc, anchor, head))
  editor.view.dispatch(tr)
}
