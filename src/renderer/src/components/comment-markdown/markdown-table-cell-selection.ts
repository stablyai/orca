import type { MouseEvent as ReactMouseEvent } from 'react'
import { isMacPlatform } from '@/lib/keyboard/native-chat-shortcut'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import {
  copySelectedTableCells,
  SELECTED_TABLE_CELL,
  TABLE_WITH_SELECTED_CELLS,
  tableCellsBetween
} from '#shared/markdown/table-cell-selection'
import './markdown-table-cell-selection.css'

type Cell = HTMLTableCellElement
type Drag = { table: HTMLTableElement; anchor: Cell; x: number; y: number }

// About the gap between a table and the next paragraph.
const EDGE_SLACK_PX = 12
const HIT_INSET_PX = 4
// Opened over the table, these take Escape first; the sidebar's list is always there.
const LAYER_SELECTOR =
  '[role="menu"], [role="listbox"]:not([data-worktree-sidebar]), [role="dialog"], [role="alertdialog"]'

// One selection per document, as with text, so tables need no listeners of their own.
let selected: { table: HTMLTableElement; anchor: Cell; focus: Cell; cells: Cell[] } | null = null
let drag: Drag | null = null

function cellIn(table: HTMLTableElement, target: EventTarget | null | undefined): Cell | null {
  const element = target instanceof Text ? target.parentElement : target
  const cell = element instanceof Element ? element.closest<Cell>('td, th') : null
  return cell?.closest('table') === table ? cell : null
}

/** The cell under the pointer, or the nearest while it is beside the table or just above or below. */
function cellAt({ table, x, y }: Drag): Cell | null {
  const box = table.getBoundingClientRect()
  if (y < box.top - EDGE_SLACK_PX || y > box.bottom + EDGE_SLACK_PX) {
    return null
  }
  // A wide table's scroller shows only part of it, and its rounded corners hit nothing.
  const shown = (table.parentElement ?? table).getBoundingClientRect()
  const left = Math.max(box.left, shown.left) + HIT_INSET_PX
  const right = Math.min(box.right, shown.right) - HIT_INSET_PX
  const nearX = Math.max(left, Math.min(x, right))
  const nearY = Math.max(box.top + HIT_INSET_PX, Math.min(y, box.bottom - HIT_INSET_PX))
  return cellIn(table, document.elementFromPoint(nearX, nearY))
}

function selectCells(table: HTMLTableElement, anchor: Cell, focus: Cell): void {
  if (selected?.table === table && selected.anchor === anchor && selected.focus === focus) {
    return
  }
  clearCells()
  const cells = tableCellsBetween(table, anchor, focus)
  if (cells.length === 0) {
    return
  }
  selected = { table, anchor, focus, cells }
  table.setAttribute(TABLE_WITH_SELECTED_CELLS, '')
  for (const cell of cells) {
    cell.setAttribute(SELECTED_TABLE_CELL, '')
  }
  document.addEventListener('selectionchange', onSelectionChange)
  // First, or a page's own Escape would close it before the cells clear.
  addAppKeyListener('keydown', onKeyDown, { first: true })
}

function clearCells(): void {
  selected?.table.removeAttribute(TABLE_WITH_SELECTED_CELLS)
  for (const cell of selected?.cells ?? []) {
    cell.removeAttribute(SELECTED_TABLE_CELL)
  }
  selected = null
  document.removeEventListener('selectionchange', onSelectionChange)
  removeAppKeyListener('keydown', onKeyDown)
}

/** Follows the pointer; away from the table, the text the browser selects there decides. */
function extendDrag(current: Drag): void {
  const { table, anchor } = current
  const focus = cellAt(current) ?? cellIn(table, document.getSelection()?.focusNode)
  if (!focus) {
    clearCells()
  } else if (selected || focus !== anchor) {
    selectCells(table, anchor, focus)
  }
}

function onMouseMove(event: MouseEvent): void {
  if (!drag || (event.buttons & 1) === 0) {
    endDrag()
    return
  }
  drag.x = event.clientX
  drag.y = event.clientY
  extendDrag(drag)
}

function onSelectionChange(): void {
  if (drag) {
    // Scrolling under a still pointer moves the selection without a mouse move.
    extendDrag(drag)
    return
  }
  const selection = document.getSelection()
  if (
    selection?.anchorNode !== selected?.cells.at(0) ||
    selection?.focusNode !== selected?.cells.at(-1)
  ) {
    clearCells()
  }
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.isComposing || !selected) {
    return
  }
  // Another page now covers the table, so this key is that page's.
  if (!selected.table.checkVisibility()) {
    clearCells()
    return
  }
  const layer = event.target instanceof Element ? event.target.closest(LAYER_SELECTOR) : null
  if (layer && !layer.contains(selected.table)) {
    return
  }
  event.preventDefault()
  event.stopPropagation()
  clearCells()
  endDrag()
  document.getSelection()?.removeAllRanges()
}

function endDrag(): void {
  drag = null
  document.removeEventListener('mousemove', onMouseMove)
  document.removeEventListener('mouseup', endDrag)
  const first = selected?.cells.at(0)
  const last = selected?.cells.at(-1)
  if (first && last) {
    // Whole cells, so quoting and menus see every selected one and a streaming redraw keeps them.
    document.getSelection()?.setBaseAndExtent(first, 0, last, last.childNodes.length)
  }
}

function onTableMouseDown(event: ReactMouseEvent<HTMLTableElement>): void {
  const table = event.currentTarget
  const pressed = cellIn(table, event.target)
  const opensMenu = event.button !== 0 || (event.ctrlKey && isMacPlatform())
  if (opensMenu || !pressed) {
    return
  }
  const selection = document.getSelection()
  const extended =
    event.shiftKey &&
    (selected?.table === table ? selected.anchor : cellIn(table, selection?.anchorNode))
  drag = { table, anchor: extended || pressed, x: event.clientX, y: event.clientY }
  document.addEventListener('mousemove', onMouseMove)
  document.addEventListener('mouseup', endDrag)
  if (extended) {
    extendDrag(drag)
  } else if (selected) {
    // A press on selected text would drag that text instead of starting a new selection.
    clearCells()
    selection?.removeAllRanges()
  }
}

/** Selects a table's cells as a rectangle once a drag or Shift+click reaches a second cell. */
export const MARKDOWN_TABLE_CELL_SELECTION_PROPS = {
  onMouseDown: onTableMouseDown,
  onCopy: copySelectedTableCells
}
