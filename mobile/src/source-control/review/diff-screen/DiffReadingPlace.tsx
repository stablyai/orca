import { Component, type RefObject } from 'react'
import { Platform } from 'react-native'
import {
  readListPlace,
  showListPlace,
  type ListPlace,
  type RowFrames,
  type ScrollableList
} from '../../../components/list/list-place'
import { DIFF_LINE_ID_PREFIX } from '../diff-state/mobile-diff-format'
import type { mobileDiffLineMoves } from '../diff-state/mobile-diff-line-changes'
import type { MobileDiffLine } from '../diff-state/mobile-diff-lines'
import type { MobileDiffReviewRow } from '../diff-state/mobile-diff-review-rows'

type Rows = readonly MobileDiffReviewRow[]
type Props = {
  list: RefObject<ScrollableList | null>
  lines: readonly MobileDiffLine[]
  rows: Rows
  lineHeight: number
  /** Handed in, so this can share a chunk with routes that never compare lines. */
  movesOf: typeof mobileDiffLineMoves
}

/** A line's number now, how far under the list's top it was drawn, and where the list has to be for it. */
type HeldLine = { line: number; top: number; place: ListPlace }

const LINE_ROWS = `[id^="${DIFF_LINE_ID_PREFIX}"]`
const topOf = (row: Element, view: Element) =>
  row.getBoundingClientRect().top - view.getBoundingClientRect().top

/** What a row's height goes by: line rows are one line high unless they hold notes, which stay with their number. */
const heightKey = (row: Rows[number]) =>
  row.kind === 'line'
    ? `line:${row.line.kind}:${row.line.newLineNumber}`
    : row.kind === 'fold'
      ? row.kind
      : row.key

/** Every row's place in the new list, so none moves as the list draws the ones it has not measured. */
function framesOf(rows: Rows, before: Rows, measured: RowFrames, lineHeight: number): RowFrames {
  const heights = new Map<string, number>()
  for (const row of before) {
    const length = measured[row.key]?.length
    if (length !== undefined && (row.kind !== 'line' || length > lineHeight + 1)) {
      heights.set(heightKey(row), length)
    }
  }
  let offset = 0
  return Object.fromEntries(
    rows.map((row, index) => {
      const length = heights.get(heightKey(row)) ?? lineHeight
      const frame = { offset, length, index }
      offset += length
      return [row.key, frame]
    })
  )
}

/**
 * Goes right after the diff's list. An agent's edit above the reader must not move the text they are
 * on, so the first line in sight that is still there keeps its place.
 */
export class DiffReadingPlace extends Component<Props> {
  private view(): HTMLElement | null {
    const view: unknown = this.props.list.current?.getScrollResponder()?.getNativeScrollRef()
    return Platform.OS === 'web' && view instanceof HTMLElement ? view : null
  }

  // Only a snapshot sees where the lines were drawn before the change.
  override getSnapshotBeforeUpdate(previous: Props): HeldLine | null {
    const { lines, rows, lineHeight, movesOf } = this.props
    const list = this.props.list.current
    const view = previous.lines === lines ? null : this.view()
    if (!list || !view) {
      return null
    }
    const moves = movesOf(previous.lines, lines)
    for (const element of view.querySelectorAll(LINE_ROWS)) {
      const top = topOf(element, view)
      if (top < 0) {
        continue
      }
      if (top >= view.clientHeight) {
        break
      }
      const number = Number(element.id.slice(DIFF_LINE_ID_PREFIX.length))
      const was = previous.lines.findIndex(
        ({ kind, newLineNumber }) => kind !== 'delete' && newLineNumber === number
      )
      const now = moves[was]
      const line = lines[now ?? -1]?.newLineNumber
      const row = rows.find((next) => next.kind === 'line' && next.lineIndex === now)
      if (row && line !== undefined) {
        const measured = readListPlace(list).frames ?? {}
        const frames = framesOf(rows, previous.rows, measured, lineHeight)
        return { line, top, place: { y: (frames[row.key]?.offset ?? 0) - top, frames } }
      }
    }
    return null
  }

  override componentDidUpdate(_previous: Props, _state: unknown, held: HeldLine | null): void {
    const list = this.props.list.current
    if (held && list && Math.abs(this.drift(held) ?? Infinity) >= 1) {
      showListPlace(list, held.place)
      // Rows not measured yet can be higher than they were taken for.
      this.forceUpdate(() => {
        const view = this.view()
        if (view) {
          view.scrollTop += this.drift(held) ?? 0
        }
      })
    }
  }

  /** How far the held line is from where it was; null while the list has not drawn it. */
  private drift({ line, top }: HeldLine): number | null {
    const view = this.view()
    const row = view?.querySelector(`[id="${DIFF_LINE_ID_PREFIX}${line}"]`)
    return view && row ? topOf(row, view) - top : null
  }

  override render(): null {
    return null
  }
}
