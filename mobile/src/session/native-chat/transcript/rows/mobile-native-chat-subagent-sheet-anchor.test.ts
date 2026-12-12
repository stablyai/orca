import { expect, it } from 'vitest'
import {
  pickSubagentSheetAnchor,
  subagentSheetAnchorShift,
  type SubagentSheetCell
} from './mobile-native-chat-subagent-sheet-anchor'

type Row = { key: string; height: number }

// Lay rows out newest first from offset 0, as the inverted sheet does.
function layout(rows: readonly Row[]): SubagentSheetCell[] {
  let top = 0
  return rows.map(({ key, height }) => {
    const cell = { key, top, height }
    top += height
    return cell
  })
}

const rows: Row[] = [
  { key: 'r5', height: 120 },
  { key: 'r4', height: 300 },
  { key: 'r3', height: 200 }
]

function shiftAfter(offset: number, next: readonly Row[]): number {
  const anchor = pickSubagentSheetAnchor(layout(rows), offset)
  const cell = layout(next).find((c) => c.key === anchor?.key)
  return subagentSheetAnchorShift(anchor, cell && cell.top + cell.height, 80)
}

it('moves a scrolled-up reader by newest-end growth only', () => {
  const newRow = [{ key: 'r6', height: 150 }, ...rows]
  const streamed = [{ key: 'r5', height: 400 }, ...rows.slice(1)]
  const olderPage = [...rows, { key: 'r2', height: 500 }]
  // Reader at 450 is anchored on r3, the first row ending past it.
  expect(shiftAfter(450, newRow)).toBe(150)
  expect(shiftAfter(450, streamed)).toBe(280)
  expect(shiftAfter(450, olderPage)).toBe(0)
  // Reader at 100 is inside the streaming r5; its older edge carries the growth.
  expect(shiftAfter(100, streamed)).toBe(280)
  // Near the tail the list follows new output instead.
  expect(shiftAfter(60, newRow)).toBe(0)
  expect(shiftAfter(60, streamed)).toBe(0)
})
