import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { diffArrays } from 'diff'
import type { SourceBlock } from './rich-markdown-block-source'
import { mergeWords3Way } from './rich-markdown-three-way-merge'

const MAX_CHANGED_ROWS = 64
const TABLE_DELIMITER =
  /^(?=[^\n]*[:|]) {0,3}(?:\|[ \t]*)?:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*(?:\|[ \t]*)?$/

function hasSimpleRows(table: ProseMirrorNode, header: ProseMirrorNode): boolean {
  return table.children.every(
    (row) =>
      row.childCount === header.childCount &&
      row.children.every(
        (cell, i) =>
          cell.attrs.align === header.child(i).attrs.align &&
          !(cell.attrs.colspan > 1 || cell.attrs.rowspan > 1)
      )
  )
}

type SerializeTable = (document: ProseMirrorNode) => string

// Render only this row with its header so column padding elsewhere cannot affect the merge.
function renderRow(
  table: ProseMirrorNode,
  index: number,
  header: ProseMirrorNode,
  serialize: SerializeTable
): string | null {
  const rows = [header]
  if (index > 0) {
    rows.push(table.child(index))
  }
  const doc = table.type.schema.topNodeType.create(null, [table.type.create(table.attrs, rows)])
  const lines = serialize(doc).split('\n').filter(Boolean)
  return lines.length === rows.length + 1 ? lines[index === 0 ? 0 : 2] : null
}

export function reconcileTableBlockSource(
  previous: SourceBlock,
  next: SourceBlock,
  serializeTable: SerializeTable
): string | null {
  const before = previous.node
  const after = next.node
  const header = before.firstChild
  const nextHeader = after.firstChild
  if (
    before.type.name !== 'table' ||
    after.type !== before.type ||
    !header ||
    !nextHeader ||
    !header.childCount ||
    !hasSimpleRows(before, header) ||
    !hasSimpleRows(after, header)
  ) {
    return null
  }

  const raw = previous.source.split('\n')
  if (raw.length !== before.childCount + 1 || !TABLE_DELIMITER.test(raw[1])) {
    return null
  }
  const changes = diffArrays(before.children.slice(1), after.children.slice(1), {
    comparator: (a, b) => a.eq(b),
    maxEditLength: MAX_CHANGED_ROWS * 2
  })
  if (!changes) {
    return null
  }

  const mergeRow = (oldIndex: number | null, newIndex: number): string | null => {
    // Use the same header for paired body rows so a wider heading cannot introduce padding edits.
    const editedHeader = oldIndex !== null && newIndex > 0 ? header : nextHeader
    const edited = renderRow(after, newIndex, editedHeader, serializeTable)
    if (edited === null || oldIndex === null) {
      return edited
    }
    const base = renderRow(before, oldIndex, header, serializeTable)
    if (base === null) {
      return null
    }
    const source = raw[oldIndex === 0 ? 0 : oldIndex + 1]
    const merged = mergeWords3Way(base, source, edited, 10)
    return merged === null || merged.includes('\n') ? edited : merged
  }

  const sameHeader = header.eq(nextHeader)
  const first = sameHeader ? raw[0] : mergeRow(0, 0)
  if (first === null) {
    return null
  }
  const lines = [first, raw[1]]
  let changed = sameHeader ? 0 : 1
  let oldRow = 1
  let newRow = 1
  for (let i = 0; i < changes.length; i++) {
    const change = changes[i]
    if (!change.removed && !change.added) {
      for (let j = 0; j < change.count; j++) {
        lines.push(raw[oldRow + 1])
        oldRow++
        newRow++
      }
      continue
    }

    const removed = change.removed ? change.count : 0
    let added = change.added ? change.count : 0
    if (change.removed && changes[i + 1]?.added) {
      i++
      added = changes[i].count
    }
    changed += Math.max(removed, added)
    if (changed > MAX_CHANGED_ROWS) {
      return null
    }
    for (let j = 0; j < added; j++) {
      const line = mergeRow(j < removed ? oldRow + j : null, newRow + j)
      if (line === null) {
        return null
      }
      lines.push(line)
    }
    oldRow += removed
    newRow += added
  }
  return lines.join('\n')
}
