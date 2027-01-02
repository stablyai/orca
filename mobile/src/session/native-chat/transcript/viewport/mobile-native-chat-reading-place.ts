import type { MobileNativeChatRowKeys } from '../projection/mobile-native-chat-row-keys'
import {
  mobileNativeChatMarkedElement,
  mobileNativeChatRowAddress
} from './mobile-native-chat-reading-mark'
import {
  mobileNativeChatDiagram,
  mobileNativeChatDiagramMovesRow,
  mobileNativeChatReadingParts,
  mobileNativeChatScrollRootKey
} from './mobile-native-chat-scroll-root-handle'
import type { MobileNativeChatScrollRoots } from './mobile-native-chat-scroll-roots'
import { mobileNativeChatRowId } from './mobile-native-chat-user-rows'

export { mobileNativeChatRowId }

type Box = { top: number; bottom: number }

type Tagged = {
  style?: { paddingTop: string }
  getBoundingClientRect: () => Box
  getAttribute: (name: string) => string | null
  querySelectorAll: (selector: string) => ArrayLike<Tagged>
}
type Sibling = Tagged & { nextElementSibling: Sibling | null }
type RowBox = Sibling & { children: ArrayLike<Sibling> }
export type MobileNativeChatScrollNode = Tagged & {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
  querySelector: (selector: string) => RowBox | null
}

type Keys = Pick<MobileNativeChatRowKeys, 'current' | 'placement'>

export type MobileNativeChatReadingUnit = {
  key: string
  /** From the scroller's top, so a place saved on an earlier visit holds if the scroller moved. */
  top: number
  member?: string
  /** Path to a diagram above the reader. Its bottom anchors the text below. */
  diagram?: number[]
  placed: string
}

/** How many screens of rows the page list draws above the view. */
export const DRAW_AHEAD_SCREENS = 3

const ROW = mobileNativeChatRowId('')
const MEMBER = 'chat-member:'
const ROWS = 'data-chat-rows'

// Lets the reading place index rows instead of searching the page.
export const mobileNativeChatRowBoxProps = { [ROWS]: '' }

export function mobileNativeChatMemberId(id: string): string {
  return `${MEMBER}${id}`
}

// Compare ids directly; do not interpolate arbitrary ids into selectors.
function tagged(node: Tagged, prefix: string): { id: string; node: Tagged }[] {
  return Array.from(node.querySelectorAll(`[data-testid^="${prefix}"]`), (element) => ({
    id: element.getAttribute('data-testid')?.slice(prefix.length) ?? '',
    node: element
  }))
}

function onScreen(box: Box, view: Box): boolean {
  return box.bottom > view.top && box.top < view.bottom
}

// Prefer visible tool lines, then a visible run header, then the row as reading anchors.
function unitsOf(
  row: Tagged,
  view: Box,
  self: MobileNativeChatReadingUnit,
  rowBox: Box,
  previousDiagram?: number[]
): MobileNativeChatReadingUnit[] {
  const shown: MobileNativeChatReadingUnit[] = []
  const diagrams: Element[] | undefined = self.top < 0 ? [] : undefined
  const parts =
    typeof Element !== 'undefined' && row instanceof Element
      ? mobileNativeChatReadingParts(row, rowBox, diagrams).map((node) => ({
          node,
          id:
            mobileNativeChatScrollRootKey(node) !== undefined
              ? `root:${mobileNativeChatScrollRootKey(node)}`
              : (node.getAttribute('data-testid')?.slice(MEMBER.length) ?? '')
        }))
      : tagged(row, MEMBER)
  for (const { id, node } of parts) {
    const box = node.getBoundingClientRect()
    if (box.top >= view.bottom) {
      break
    }
    if (id === 'run' ? box.top >= view.top : onScreen(box, view)) {
      shown.push({ ...self, top: box.top - view.top, member: id })
    }
  }
  if (!shown.length && diagrams?.length && row instanceof Element && row.parentElement) {
    const { index, above, current } = firstRowEndingBelow(diagrams, view.top)
    // A bottom edge left above the reading line can still push the text below it.
    const readingLine = view.top + (view.bottom - view.top) / 3
    const crossing = current && current.top < view.top && current.bottom <= readingLine
    const nearest = crossing ? index : index - 1
    let at = nearest
    while (at >= 0 && !mobileNativeChatDiagramMovesRow(diagrams[at]!, row)) {
      at -= 1
    }
    const diagram = diagrams[at]
    const box = at === nearest ? (crossing ? current : above) : diagram?.getBoundingClientRect()
    if (diagram && box && box.bottom > box.top && box.bottom <= readingLine) {
      const path =
        previousDiagram && mobileNativeChatMarkedElement(row, previousDiagram) === diagram
          ? previousDiagram
          : mobileNativeChatRowAddress(diagram, row.parentElement)?.path
      if (path) {
        return [{ ...self, diagram: path, top: box.bottom - view.top }, self]
      }
    }
  }
  const lines = shown.filter((unit) => unit.member !== 'run')
  return lines.length > 0 ? lines : [shown[0] ?? self]
}

function rowIdOf(node: Tagged): string | undefined {
  const id = node.getAttribute('data-testid')
  return id?.startsWith(ROW) ? id.slice(ROW.length) : undefined
}

// The row box's children plus footer waiting rows after it; ids are read only where needed.
function drawnRows(scroller: MobileNativeChatScrollNode, rowBox?: RowBox | null): Sibling[] {
  const box = rowBox ?? scroller.querySelector(`[${ROWS}]`)
  if (!box) {
    return []
  }
  const rows = Array.from(box.children)
  for (let next = box.nextElementSibling; next; next = next.nextElementSibling) {
    if (rowIdOf(next) !== undefined) {
      rows.push(next)
    }
  }
  return rows
}

// Binary-search ordered row bottoms to avoid measuring thousands of offscreen rows.
function firstRowEndingBelow(rows: readonly Tagged[], y: number) {
  let above: Box | undefined, current: Box | undefined
  let low = 0
  let high = rows.length
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2)
    const box = rows[middle]!.getBoundingClientRect()
    if (box.bottom <= y) {
      above = box
      low = middle + 1
    } else {
      current = box
      high = middle
    }
  }
  return { index: low, above, current }
}

// Turn-status lines sit between rows untagged, so step past them to the nearest tagged row.
function nearestRow(
  rows: readonly Tagged[],
  from: number,
  step: 1 | -1
): { id: string; node: Tagged } | undefined {
  for (let at = from; at >= 0 && at < rows.length; at += step) {
    const id = rowIdOf(rows[at]!)
    if (id !== undefined) {
      return { id, node: rows[at]! }
    }
  }
  return undefined
}

export function mobileNativeChatRowOnScreen(
  scroller: MobileNativeChatScrollNode,
  rowBox: RowBox | null,
  matches: (key: string) => boolean
): boolean {
  const view = scroller.getBoundingClientRect()
  const rows = drawnRows(scroller, rowBox)
  for (let at = firstRowEndingBelow(rows, view.top).index; at < rows.length; at += 1) {
    const box = rows[at]!.getBoundingClientRect()
    if (box.top >= view.bottom) {
      return false
    }
    const key = rowIdOf(rows[at]!)
    if (box.bottom > box.top && key !== undefined && matches(key)) {
      return true
    }
  }
  return false
}

// The nearest row wholly more than `distance` above the view; it ends at or above that line.
export function mobileNativeChatRowAbove(
  scroller: MobileNativeChatScrollNode,
  distance: number,
  rowBox?: RowBox | null,
  viewRect?: Box
): string | undefined {
  const rows = drawnRows(scroller, rowBox)
  const viewTop = (viewRect ?? scroller.getBoundingClientRect()).top
  const { index: below } = firstRowEndingBelow(rows, viewTop - distance)
  return nearestRow(rows, below - 1, -1)?.id
}

export function mobileNativeChatRowBelow(
  scroller: MobileNativeChatScrollNode,
  distance: number,
  rowBox?: RowBox | null,
  viewRect?: Box
): string | undefined {
  const box = rowBox ?? scroller.querySelector(`[${ROWS}]`)
  if (!box) {
    return undefined
  }
  const rows = Array.from(box.children)
  const targetY = (viewRect ?? scroller.getBoundingClientRect()).bottom + distance
  let low = 0,
    high = rows.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (rows[mid]!.getBoundingClientRect().top < targetY) {
      low = mid + 1
    } else {
      high = mid
    }
  }
  return nearestRow(rows, low, 1)?.id
}

export const mobileNativeChatRowBoxBounds = (
  scroller: MobileNativeChatScrollNode,
  rowBox?: RowBox | null
): Box | null => (rowBox ?? scroller.querySelector(`[${ROWS}]`))?.getBoundingClientRect() ?? null

// Measure each row's vertical span (including gaps) from `fromKey` through the row box bottom before trimming.
export function measureMobileNativeChatRowHeightsFrom(
  scroller: MobileNativeChatScrollNode,
  fromKey: string,
  rowBox?: RowBox | null
): Map<string, number> {
  const heights = new Map<string, number>()
  const box = rowBox ?? scroller.querySelector(`[${ROWS}]`)
  const children = box ? Array.from(box.children) : []
  let start = children.length - 1
  while (start >= 0 && rowIdOf(children[start]!) !== fromKey) {
    start -= 1
  }
  if (!box || start < 0) {
    return heights
  }
  // Use the immediately preceding sibling (not nearestRow) so untagged trailing siblings of retained rows are not double-counted.
  const prevSibling = start > 0 ? children[start - 1] : undefined
  let prevId: string | undefined
  let prevTop = 0
  for (let i = start; i < children.length; i += 1) {
    const id = rowIdOf(children[i]!)
    if (id !== undefined) {
      const top = children[i]!.getBoundingClientRect().top
      if (prevId !== undefined) {
        heights.set(prevId, Math.max(0, top - prevTop))
        prevTop = top
      } else {
        prevTop = prevSibling ? Math.min(prevSibling.getBoundingClientRect().bottom, top) : top
      }
      prevId = id
    }
  }
  if (prevId !== undefined) {
    heights.set(prevId, Math.max(0, box.getBoundingClientRect().bottom - prevTop))
  }
  return heights
}

// Older history can add inline padding above the first message without moving its content.
export function rowContentTop(node: Tagged, box: Pick<Box, 'top'>): number {
  const gap = node.style?.paddingTop
  return gap?.endsWith('px') ? box.top + Number.parseFloat(gap) : box.top
}

export function mobileNativeChatReadingPlace(
  scroller: MobileNativeChatScrollNode,
  { placement }: Keys,
  rowBox?: RowBox | null,
  viewRect?: Box,
  previousDiagram?: number[]
): MobileNativeChatReadingUnit[] {
  const view = viewRect ?? scroller.getBoundingClientRect()
  const rows = drawnRows(scroller, rowBox)
  const { index: low, current } = firstRowEndingBelow(rows, view.top)
  let end = low
  const visibleBoxes: Box[] = []
  while (end < rows.length) {
    const rect = end === low && current ? current : rows[end]!.getBoundingClientRect()
    if (rect.top >= view.bottom) {
      break
    }
    visibleBoxes.push(rect)
    end += 1
  }
  const unit = (
    { id, node }: { id: string; node: Tagged },
    rect?: Box
  ): MobileNativeChatReadingUnit => ({
    key: id,
    top: rowContentTop(node, rect ?? node.getBoundingClientRect()) - view.top,
    placed: placement(id)
  })
  const units = rows.slice(low, end).flatMap((node, idx) => {
    const id = rowIdOf(node)
    const rowRect = visibleBoxes[idx]!
    if (id === undefined || rowRect.bottom <= rowRect.top) {
      return []
    }
    return unitsOf(node, view, unit({ id, node }, rowRect), rowRect, previousDiagram)
  })
  // The nearest rows off screen stand in when the update takes away all that was on it.
  const nearest = [nearestRow(rows, end, 1), nearestRow(rows, low - 1, -1)]
  return units.concat(nearest.flatMap((row) => (row ? [unit(row)] : [])))
}

// Follow paired results into their call’s row; runs/rows retain anchors only while their original placement identity survives.
function drawn(
  unit: MobileNativeChatReadingUnit,
  rows: Map<string, Tagged>,
  keys: Keys,
  roots?: MobileNativeChatScrollRoots
): Tagged | undefined {
  const { key, member } = unit
  if (member?.startsWith('root:')) {
    return roots?.frame(member.slice(5))
  }
  if (member === undefined) {
    const row = keys.placement(key) === unit.placed ? rows.get(key) : undefined
    if (!unit.diagram) {
      return row
    }
    if (!(row instanceof Element)) {
      return undefined
    }
    const frame = mobileNativeChatMarkedElement(row, unit.diagram)
    return frame && mobileNativeChatDiagram(frame) && mobileNativeChatDiagramMovesRow(frame, row)
      ? frame
      : undefined
  }
  const row = rows.get(member === 'run' ? key : (keys.current(key) ?? ''))
  const paired = member.startsWith('result:') ? `call:${member.slice('result:'.length)}` : member
  return row && tagged(row, MEMBER).find((m) => m.id === member || m.id === paired)?.node
}

/** How far the place's first still-drawn unit moved; undefined when none of it is drawn. */
export function mobileNativeChatReadingDrift(
  place: readonly MobileNativeChatReadingUnit[],
  scroller: MobileNativeChatScrollNode,
  keys: Keys,
  roots?: MobileNativeChatScrollRoots
): number | undefined {
  const rows = new Map(
    drawnRows(scroller).flatMap((node) => {
      const id = rowIdOf(node)
      return id === undefined ? [] : [[id, node] as const]
    })
  )
  for (const unit of place) {
    const node = drawn(unit, rows, keys, roots)
    if (node) {
      const box = node.getBoundingClientRect()
      if (box.bottom <= box.top) {
        continue
      }
      const top = unit.diagram
        ? box.bottom
        : unit.member === undefined
          ? rowContentTop(node, box)
          : box.top
      return top - scroller.getBoundingClientRect().top - unit.top
    }
  }
  return undefined
}
