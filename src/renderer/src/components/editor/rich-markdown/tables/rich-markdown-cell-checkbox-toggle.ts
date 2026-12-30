import type { Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { Fragment, ResolvedPos, type Node as ProseMirrorNode } from '@tiptap/pm/model'
import { SelectionRange, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import { CellSelection, TableMap, isInTable, selectionCell } from '@tiptap/pm/tables'
import {
  CELL_CHECKBOX_NORMALIZE_KEY,
  TABLE_CELL_CHECKBOX_NODE
} from './rich-markdown-cell-checkbox'
import { CELL_CHECKBOX_CLOSE_HISTORY_META } from './rich-markdown-cell-checkbox-normalize'

type SelectedCellPlacement = {
  rowIndex: number
  rowPos: number
  row: ProseMirrorNode
  cellIndex: number
  cellPos: number
  cellOffsetInRow: number
  cell: ProseMirrorNode
}

function hasResolvedPosPath(
  value: ResolvedPos
): value is ResolvedPos & { readonly path: readonly unknown[] } {
  return 'path' in value && Array.isArray(value.path)
}

function createResolvedPos(
  pos: number,
  path: readonly unknown[],
  parentOffset: number
): ResolvedPos | null {
  const created: unknown = Reflect.construct(ResolvedPos, [pos, path, parentOffset])
  return created instanceof ResolvedPos ? created : null
}

function buildLinearCellSelection(
  doc: ProseMirrorNode,
  tableStart: number,
  tableDepth: number,
  anchorOffset: number,
  headOffset: number,
  selectedOffsets: readonly number[],
  placements: ReadonlyMap<number, SelectedCellPlacement>
): CellSelection | null {
  const anchorInfo = placements.get(anchorOffset)
  const headInfo = placements.get(headOffset)
  if (!anchorInfo || !headInfo) {
    return null
  }
  const $tableStart = doc.resolve(tableStart)
  if (!hasResolvedPosPath($tableStart) || $tableStart.depth !== tableDepth) {
    return CellSelection.create(doc, anchorInfo.cellPos, headInfo.cellPos)
  }
  const prefix = $tableStart.path.slice(0, tableDepth * 3)
  const newTable = $tableStart.node(tableDepth)

  const resolveCell = (info: SelectedCellPlacement): ResolvedPos | null =>
    createResolvedPos(
      info.cellPos,
      [...prefix, newTable, info.rowIndex, info.rowPos, info.row, info.cellIndex, info.cellPos],
      info.cellOffsetInRow
    )

  const buildRange = (info: SelectedCellPlacement): SelectionRange | null => {
    const from = info.cellPos + 1
    const to = from + info.cell.content.size
    const basePath = [
      ...prefix,
      newTable,
      info.rowIndex,
      info.rowPos,
      info.row,
      info.cellIndex,
      info.cellPos,
      info.cell
    ]
    const $from = createResolvedPos(from, [...basePath, 0, from], 0)
    const $to = createResolvedPos(
      to,
      [...basePath, info.cell.childCount, to],
      info.cell.content.size
    )
    return $from && $to ? new SelectionRange($from, $to) : null
  }

  const headRange = buildRange(headInfo)
  const $anchorCell = resolveCell(anchorInfo)
  const $headCell = resolveCell(headInfo)
  if (!headRange || !$anchorCell || !$headCell) {
    return CellSelection.create(doc, anchorInfo.cellPos, headInfo.cellPos)
  }

  const ranges: SelectionRange[] = [headRange]
  for (let i = 0; i < selectedOffsets.length; i += 1) {
    const offset = selectedOffsets[i]
    if (offset === headOffset) {
      continue
    }
    const info = placements.get(offset)
    const range = info ? buildRange(info) : null
    if (!range) {
      return CellSelection.create(doc, anchorInfo.cellPos, headInfo.cellPos)
    }
    ranges.push(range)
  }

  // Construct CellSelection directly from precomputed cell positions to avoid O(N^2) doc.resolve/nodeAt loops.
  const selection: unknown = Object.assign(Object.create(CellSelection.prototype), {
    $anchor: ranges[0].$from,
    $head: ranges[0].$to,
    ranges,
    $anchorCell,
    $headCell
  })
  return selection instanceof CellSelection
    ? selection
    : CellSelection.create(doc, anchorInfo.cellPos, headInfo.cellPos)
}

function toggleCellNodeCheckbox(
  cell: ProseMirrorNode,
  checkboxType: ProseMirrorNode['type'],
  uncheckedCheckbox: ProseMirrorNode,
  spaceText: ProseMirrorNode,
  removeAll: boolean
): ProseMirrorNode | null {
  const paragraph = cell.firstChild
  if (!paragraph || paragraph.type.name !== 'paragraph') {
    return null
  }
  const firstChild = paragraph.firstChild
  if (removeAll) {
    if (firstChild?.type !== checkboxType) {
      return null
    }
    const nextNode = paragraph.childCount > 1 ? paragraph.child(1) : null
    const cutOffset = nextNode?.isText && nextNode.text?.startsWith(' ') ? 2 : 1
    const nextParagraph = paragraph.copy(paragraph.content.cut(cutOffset))
    return cell.copy(cell.content.replaceChild(0, nextParagraph))
  }
  if (firstChild?.type === checkboxType) {
    return null
  }
  const startsWithSpace = firstChild?.isText && /^[ \t]/.test(firstChild.text ?? '')
  const prefix = startsWithSpace
    ? Fragment.from(uncheckedCheckbox)
    : Fragment.from([uncheckedCheckbox, spaceText])
  const nextParagraph = paragraph.copy(prefix.append(paragraph.content))
  return cell.copy(cell.content.replaceChild(0, nextParagraph))
}

function toggleSingleCellCheckbox(
  state: EditorState,
  tr: Transaction,
  cell: ProseMirrorNode,
  pos: number,
  checkboxType: ProseMirrorNode['type'],
  placeEmptyCaret: boolean
): boolean {
  const paragraph = cell.firstChild
  if (!paragraph || paragraph.type.name !== 'paragraph') {
    return false
  }
  const paraStart = pos + 2
  const firstChild = paragraph.firstChild
  if (firstChild?.type === checkboxType) {
    const nextNode = paragraph.childCount > 1 ? paragraph.child(1) : null
    const deleteEnd =
      nextNode?.isText && nextNode.text?.startsWith(' ') ? paraStart + 2 : paraStart + 1
    tr.delete(paraStart, deleteEnd)
    return true
  }
  const startsWithSpace = firstChild?.isText && /^[ \t]/.test(firstChild.text ?? '')
  if (startsWithSpace) {
    tr.insert(paraStart, checkboxType.create({ checked: false }))
  } else {
    tr.insert(paraStart, [checkboxType.create({ checked: false }), state.schema.text(' ')])
    if (placeEmptyCaret && paragraph.content.size === 0) {
      tr.setSelection(TextSelection.create(tr.doc, paraStart + 2))
    }
  }
  return true
}

function toggleCellSelectionCheckboxes(
  state: EditorState,
  tr: Transaction,
  selection: CellSelection,
  checkboxType: ProseMirrorNode['type']
): boolean {
  const { $anchorCell, $headCell } = selection
  const table = $anchorCell.node(-1)
  const tableStart = $anchorCell.start(-1)
  const tableDepth = $anchorCell.depth - 1
  const anchorOffset = $anchorCell.pos - tableStart
  const headOffset = $headCell.pos - tableStart
  const map = TableMap.get(table)
  const selectedOffsets = map.cellsInRect(map.rectBetween(anchorOffset, headOffset))
  if (selectedOffsets.length === 0) {
    return false
  }

  let minSelectedOffset = Infinity
  let maxSelectedOffset = -1
  const selectedOffsetSet = new Set<number>()
  for (let i = 0; i < selectedOffsets.length; i += 1) {
    const offset = selectedOffsets[i]
    selectedOffsetSet.add(offset)
    if (offset < minSelectedOffset) {
      minSelectedOffset = offset
    }
    if (offset > maxSelectedOffset) {
      maxSelectedOffset = offset
    }
  }

  let minRowIndex = -1
  let maxRowIndex = -1
  let firstRowOffset = 0
  let lastRowEndOffset = 0
  let targetCount = 0
  let allHaveCheckbox = true
  let singleTargetCell: ProseMirrorNode | null = null
  let singleTargetPos = -1

  table.forEach((row, rowOffset, rowIndex) => {
    const rowEndOffset = rowOffset + row.nodeSize
    if (rowEndOffset <= minSelectedOffset || rowOffset > maxSelectedOffset) {
      return
    }
    if (minRowIndex === -1) {
      minRowIndex = rowIndex
      firstRowOffset = rowOffset
    }
    maxRowIndex = rowIndex
    lastRowEndOffset = rowEndOffset

    let cellOffset = rowOffset + 1
    for (let col = 0; col < row.childCount; col += 1) {
      const cell = row.child(col)
      if (selectedOffsetSet.has(cellOffset) && cell.firstChild?.type.name === 'paragraph') {
        targetCount += 1
        singleTargetCell = cell
        singleTargetPos = tableStart + cellOffset
        if (cell.firstChild.firstChild?.type !== checkboxType) {
          allHaveCheckbox = false
        }
      }
      cellOffset += cell.nodeSize
    }
  })

  if (targetCount === 0) {
    return false
  }
  if (targetCount === 1 && singleTargetCell) {
    return toggleSingleCellCheckbox(
      state,
      tr,
      singleTargetCell,
      singleTargetPos,
      checkboxType,
      false
    )
  }

  const uncheckedCheckbox = checkboxType.create({ checked: false })
  const spaceText = state.schema.text(' ')
  const updatedRows: ProseMirrorNode[] = []
  const placements = new Map<number, SelectedCellPlacement>()
  const firstRowPos = tableStart + firstRowOffset
  let runningNewRowPos = firstRowPos
  let oldRowOffset = firstRowOffset
  let changed = false

  for (let rowIndex = minRowIndex; rowIndex <= maxRowIndex; rowIndex += 1) {
    const row = table.child(rowIndex)
    const nextCells: ProseMirrorNode[] = []
    const rowSelectedEntries: { oldOffset: number; placement: SelectedCellPlacement }[] = []
    let oldCellOffset = oldRowOffset + 1
    let newCellOffsetInRow = 0
    let rowChanged = false

    for (let col = 0; col < row.childCount; col += 1) {
      const cell = row.child(col)
      const isSelected = selectedOffsetSet.has(oldCellOffset)
      let nextCell = cell
      if (isSelected) {
        const toggled = toggleCellNodeCheckbox(
          cell,
          checkboxType,
          uncheckedCheckbox,
          spaceText,
          allHaveCheckbox
        )
        if (toggled) {
          nextCell = toggled
          rowChanged = true
          changed = true
        }
        rowSelectedEntries.push({
          oldOffset: oldCellOffset,
          placement: {
            rowIndex,
            rowPos: runningNewRowPos,
            row,
            cellIndex: col,
            cellPos: runningNewRowPos + 1 + newCellOffsetInRow,
            cellOffsetInRow: newCellOffsetInRow,
            cell: nextCell
          }
        })
      }
      nextCells.push(nextCell)
      oldCellOffset += cell.nodeSize
      newCellOffsetInRow += nextCell.nodeSize
    }

    const nextRow = rowChanged ? row.copy(Fragment.from(nextCells)) : row
    for (let i = 0; i < rowSelectedEntries.length; i += 1) {
      const entry = rowSelectedEntries[i]
      entry.placement.row = nextRow
      placements.set(entry.oldOffset, entry.placement)
    }
    updatedRows.push(nextRow)
    runningNewRowPos += nextRow.nodeSize
    oldRowOffset += row.nodeSize
  }

  if (!changed) {
    return false
  }

  tr.replaceWith(firstRowPos, tableStart + lastRowEndOffset, updatedRows)
  const restoredSelection = buildLinearCellSelection(
    tr.doc,
    tableStart,
    tableDepth,
    anchorOffset,
    headOffset,
    selectedOffsets,
    placements
  )
  if (restoredSelection) {
    tr.setSelection(restoredSelection)
  }
  return true
}

export function toggleRichMarkdownChecklist(editor: Editor): boolean {
  if (!editor.isEditable) {
    return false
  }
  if (!isInTable(editor.state)) {
    return editor.chain().focus().toggleTaskList().run()
  }
  return editor
    .chain()
    .focus()
    .command(({ state, tr }) => {
      const checkboxType = state.schema.nodes[TABLE_CELL_CHECKBOX_NODE]
      if (!checkboxType) {
        tr.setMeta('preventDispatch', true)
        return false
      }
      let changed = false
      if (state.selection instanceof CellSelection) {
        changed = toggleCellSelectionCheckboxes(state, tr, state.selection, checkboxType)
      } else {
        const $cell = selectionCell(state)
        const cell = $cell.nodeAfter
        if (cell) {
          changed = toggleSingleCellCheckbox(
            state,
            tr,
            cell,
            $cell.pos,
            checkboxType,
            state.selection instanceof TextSelection && state.selection.empty
          )
        }
      }
      if (!changed) {
        tr.setMeta('preventDispatch', true)
        return false
      }
      tr.setMeta(CELL_CHECKBOX_NORMALIZE_KEY, CELL_CHECKBOX_CLOSE_HISTORY_META)
      closeHistory(tr)
      return true
    })
    .run()
}
