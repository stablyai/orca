// A group's shown rows, drawn only where the panel shows them. Rows have two heights (one line, or two
// with a chat line), read from drawn rows, so positions come from counts. Drawn rows are in flow,
// with the rows not drawn standing as gaps of their height, so the browser keeps the reading position as
// for any list. Rows keep their keys at every size, so a group never remounts its rows as it grows or
// shrinks. One row is in the Tab
// order; Tab past its last control (Shift+Tab before its first) and the arrows, Home and End move between
// rows, drawing the next one first (at the group's first or last row the keys go on). The row holding focus, the
// group's Tab stop, and Back's row stay drawn wherever the panel scrolls. A short group draws every row
// and leaves Tab and the keys to the panel, as a plain list does.
import { Fragment, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { BotItem } from '../../../../../../shared/bots/items/bot-items'
import { botItemsDocumentHidden, type BotItemsViewport } from './bot-items-viewport'
import {
  DEFAULT_ROW_SIZES,
  mixedGeometry,
  NO_ROW_SIZES_KNOWN,
  readMissingRowSizes,
  readRowSizeEnvironment,
  rowsInView,
  uniformGeometry
} from './bot-item-rows-geometry'
import { focusFellToNothing } from '../../needs-you/use-needs-you-focus'
import {
  bandOf,
  indexOfPicks,
  relocated,
  sameBand,
  samePick,
  sameWindowRange,
  survivingRow,
  type RowPick,
  type WindowRange
} from './bot-item-row-picks'
import {
  focusBotItemBackRow,
  focusBotItemRow,
  groupFocusLeft,
  handleBotItemRowsKeyDown,
  registerBotItemGroupFocus,
  type BotItemRowEdge
} from './bot-item-row-tab-stops'
import { useBotItemRowFocusRecovery } from './use-bot-item-row-focus-recovery'

/** Drawn past each edge of the panel, so a scroll shows rows already there. */
const OVERSCAN_PX = 300
/** Rows drawn while the panel's scroller isn't known yet. */
const FIRST_ROWS = 40
/** A group this short draws every row and keeps each in the Tab order, as a plain list would. */
const ALL_ROWS = 50

type Range = { start: number; end: number }

const NO_INDEXES: readonly number[] = []

export function BotItemRowsWindow({
  items: rows,
  rowKey,
  placed,
  viewport,
  label,
  renderRow,
  backUid,
  onBackFocused,
  disabled = false,
  recoverFocus = false,
  searchArrows = false
}: {
  /** The group's shown rows, in order. */
  items: readonly BotItem[]
  rowKey?: (item: BotItem) => string
  /** Which rows name their chat on a second line; null when none can. */
  placed: ((item: BotItem) => boolean) | null
  viewport: BotItemsViewport
  /** The group's name, which the list is announced by. */
  label: string
  /** `tabbable`: the row is in the Tab order. */
  renderRow: (item: BotItem, tabbable: boolean) => React.ReactNode
  /** Back's row: drawn until it has focus, then `onBackFocused`. */
  backUid: string | null
  onBackFocused: () => void
  /** The rows' controls are off (the host is offline): rows themselves take focus, so the keys still
   *  reach every row and a screen reader reads each one. */
  disabled?: boolean
  /** Recovers keyboard focus on removal or live reorder in plain-list mode (active Needs you search). */
  recoverFocus?: boolean
  /** Enables cross-group ArrowUp/ArrowDown navigation across search results. */
  searchArrows?: boolean
}): React.JSX.Element {
  const container = useRef<HTMLDivElement | null>(null)
  const items = useMemo(
    () => (rowKey ? rows.map((item) => ({ uid: rowKey(item) })) : rows),
    [rows, rowKey]
  )
  const count = items.length
  // Between half and all of ALL_ROWS a group keeps the mode it has, so updates around the threshold don't
  // remount rows; well below it (filtered down, say) it's a plain list again.
  const [windowed, setWindowed] = useState(count > ALL_ROWS)
  if (windowed !== (count > ALL_ROWS || (windowed && count > ALL_ROWS / 2))) {
    setWindowed(!windowed)
  }
  const all = windowed ? count <= ALL_ROWS / 2 : count <= ALL_ROWS
  // Heights follow from which rows have a chat line: in one bot's list none do, so positions are a count.
  // Keyed by those heights alone, so content changes leave the positions as they were.
  const tallKey = useMemo(
    () => (placed ? rows.map((item) => (placed(item) ? '1' : '0')).join('') : ''),
    [rows, placed]
  )
  const [sizes, setSizes] = useState(DEFAULT_ROW_SIZES)
  const sizesKnown = useRef(NO_ROW_SIZES_KNOWN)
  const sizesEnvironment = useRef<string | null>(null)
  const geometry = useMemo(
    () =>
      tallKey.includes('1')
        ? mixedGeometry(
            [...tallKey].map((flag) => flag === '1'),
            sizes
          )
        : uniformGeometry(count, sizes),
    [count, tallKey, sizes]
  )
  const indexOf = useMemo(() => indexOfPicks(items), [items])
  // This group's height changing (rows becoming one or two lines with the count unchanged) moves the
  // groups below it, even with the list's height unchanged: they measure again before it's painted.
  useLayoutEffect(() => viewport.flush(), [geometry.total, viewport])
  const [windowRange, setRange] = useState<WindowRange>(() => ({
    start: 0,
    end: Math.min(count, FIRST_ROWS),
    band: bandOf(items, 0, Math.min(count, FIRST_ROWS))
  }))
  const range = useMemo(
    (): Range => (all ? { start: 0, end: count } : windowRange),
    [all, count, windowRange]
  )
  // Rows change before the range follows them: the rows drawn until now that moved out of it stay drawn
  // wherever they went, so however many rows an update adds or removes above the view, the browser keeps
  // a row it can hold the reading position by. The range measured right after lets them go.
  const { carried, drifted } = useMemo(() => {
    if (all) {
      return { carried: NO_INDEXES, drifted: false }
    }
    const { band, start, end } = windowRange
    const now = band.map((pick) => indexOf(pick))
    const moved = now.filter((index) => index >= 0 && (index < start || index >= end))
    return {
      carried: moved.length > 0 ? moved : NO_INDEXES,
      drifted: now.some((index, offset) => index !== band[offset]!.at)
    }
  }, [all, windowRange, indexOf])
  const contentTop = useRef<number | null>(null)
  // What a view notice changes, to commit with every other group's change of that notice; null for nothing.
  const measureChange = useLatestHandler((): (() => void) | null => {
    const box = viewport.read()
    const element = container.current
    // A scroll moves every group alike: the group's place in the content, measured when the layout last
    // changed, gives where it is with no layout read, however far from the view it is.
    const rect =
      box && element && (!viewport.scrollOnly() || contentTop.current === null)
        ? element.getBoundingClientRect()
        : null
    if (box && rect) {
      contentTop.current = rect.top - box.top + box.scrolled
    }
    const top =
      box && element && contentTop.current !== null
        ? box.top + contentTop.current - box.scrolled
        : null
    let next: Range = { start: 0, end: Math.min(count, FIRST_ROWS) }
    if (box && top !== null) {
      const from = box.top - top - OVERSCAN_PX
      const to = box.bottom - top + OVERSCAN_PX
      next =
        count === 0 || to <= 0 || from >= geometry.total
          ? { start: 0, end: 0 }
          : { start: geometry.indexAt(Math.max(0, from)), end: geometry.indexAt(to) + 1 }
    }
    // Each kind of row is read once per typography/scale environment so per-row height drift never
    // re-invalidates `sizesKnown` into a synchronous layout-effect oscillation.
    const sizeEnvironment = element && rect !== null ? readRowSizeEnvironment(element) : null
    if (sizeEnvironment !== null && sizesEnvironment.current !== sizeEnvironment) {
      sizesEnvironment.current = sizeEnvironment
      sizesKnown.current = NO_ROW_SIZES_KNOWN
    }
    const found =
      element && next.end > next.start
        ? readMissingRowSizes(element, sizes, sizesKnown.current, tallKey, windowRange)
        : { sizes, known: sizesKnown.current }
    const read = found.sizes
    sizesKnown.current = found.known
    const rangeUnchanged = sameWindowRange(windowRange, items, next.start, next.end)
    // An unchanged range over the same rows (most scroll frames) updates nothing.
    if (read === sizes && rangeUnchanged) {
      return null
    }
    // New heights re-position the rows, which measures again.
    return () => {
      if (read !== sizes) {
        setSizes(read)
      }
      if (!rangeUnchanged) {
        setRange({ ...next, band: bandOf(items, next.start, next.end) })
      }
    }
  })
  const measure = useLatestHandler((): void => measureChange()?.())
  // A short group draws every row and needs no view. A long one listens once for as long as it windows.
  useLayoutEffect(
    () => (all ? undefined : viewport.subscribe(measureChange)),
    [all, viewport, measureChange]
  )
  // When the rows' positions change, the drawn range follows: an update can move this group's rows
  // without the panel scrolling or the list changing height, which no notice would report. A content
  // change leaves the positions, so it reads nothing. A hidden window measures as it shows again. A short
  // group's range is every row, kept current so it starts from there if it grows long.
  const drawAll = useLatestHandler((): void => {
    if (sameWindowRange(windowRange, items, 0, count)) {
      return
    }
    const band = bandOf(items, 0, count)
    setRange((was) =>
      was.start === 0 && was.end === count && sameBand(was.band, band)
        ? was
        : { start: 0, end: count, band }
    )
  })
  useLayoutEffect(() => {
    if (!all && !botItemsDocumentHidden()) {
      measure()
    }
  }, [all, count, geometry, measure])
  // A short group's band follows its rows (at most 50, no layout read), so crossing 50 carries them.
  useLayoutEffect(() => {
    if (all) {
      drawAll()
    }
  }, [all, items, drawAll])
  // Once the browser has laid out the carried rows (and kept its place by them), measure to let them go.
  // Rows that moved within the range need no measure: the range is re-based onto them, so later updates
  // find them where they are.
  const rebase = useLatestHandler((): void => {
    if (sameWindowRange(windowRange, items, windowRange.start, windowRange.end)) {
      return
    }
    setRange((was) => {
      const nextBand = bandOf(items, was.start, was.end)
      return sameBand(was.band, nextBand) ? was : { ...was, band: nextBand }
    })
  })
  useLayoutEffect(() => {
    if (carried.length > 0 && !botItemsDocumentHidden()) {
      measure()
    } else if (drifted && carried.length === 0) {
      rebase()
    }
  }, [carried, drifted, measure, rebase])

  // Focus inside a row keeps it drawn and makes it the group's Tab stop until focus moves elsewhere on the
  // page. A window losing focus (Orca in the background) keeps both, so the row is there when Orca comes back.
  const [focused, setFocused] = useState<RowPick | null>(null)
  // Until a row is focused, the Tab stop is the group's first row, whichever that is now.
  const [stop, setStop] = useState<RowPick | null>(null)
  // A short group keeps no focus state, so growing long takes the row holding focus from the page.
  const seedFocus = useLatestHandler((): void => {
    const active = document.activeElement
    const uid = container.current?.contains(active)
      ? active?.closest<HTMLElement>('[data-bot-item-row]')?.dataset.botItemRow
      : undefined
    const at = uid === undefined ? -1 : items.findIndex((item) => item.uid === uid)
    // Picks from an earlier long phase are stale: the row focused now, or none, is where it starts.
    const pick = uid !== undefined && at >= 0 ? { uid, at } : null
    setFocused(pick)
    setStop(pick)
  })
  useLayoutEffect(() => {
    if (!all) {
      seedFocus()
    }
  }, [all, seedFocus])
  // The row an arrow moved to: drawn, then focused as it mounts (scrolled to, unless `quiet`).
  // Focus somewhere in the group: the end's Shift+Tab entry steps aside.
  const [focusWithin, setFocusWithin] = useState(false)
  const focusRecovery = useBotItemRowFocusRecovery(container, items, recoverFocus && all, disabled)
  const [target, setTarget] = useState<
    (RowPick & { quiet?: boolean; edge?: BotItemRowEdge }) | null
  >(null)
  const backPick = useMemo(() => (backUid === null ? null : { uid: backUid, at: 0 }), [backUid])
  const stopIndex = useMemo(() => indexOf(stop), [indexOf, stop])
  const focusedIndex = useMemo(() => indexOf(focused), [indexOf, focused])
  const targetIndex = useMemo(() => indexOf(target), [indexOf, target])
  const backIndex = useMemo(() => indexOf(backPick), [indexOf, backPick])
  // A row that moved is found at its new place from now on, and one that left is let go, so later
  // updates find each pick at once. A pick set since this render (focus as a row mounts) is kept.
  // The row holding focus leaving (marked Done, say) drops focus to the page: the row now in its place
  // (the next one still here, however many left with it) takes it, keeping it in view, so the owner
  // carries on from there. Only focus this commit dropped is handed on; focus the owner had already
  // taken elsewhere stays there.
  const focusedAtRender = typeof document === 'undefined' ? null : document.activeElement
  const itemsBefore = useRef(items)
  const refocus = useLatestHandler((left: RowPick): void => {
    // The dropped control was in the row that left (still its parent, off the page), not another list's.
    const inRow =
      focusedAtRender?.closest<HTMLElement>('[data-bot-item-row]')?.dataset.botItemRow === left.uid
    if (!inRow || focusedAtRender?.isConnected || !focusFellToNothing()) {
      return
    }
    // Focus handed to a row out of view would act on a row the owner can't see.
    const inView = rowsInView(viewport.read(), container.current, geometry)
    const index = survivingRow(items, itemsBefore.current, left, inView)
    const next = items[index]
    if (next) {
      setTarget({ uid: next.uid, at: index, quiet: true })
    }
  })
  useLayoutEffect(() => {
    if (focused !== null && focusedIndex < 0) {
      refocus(focused)
    }
    const nextStop = relocated(stop, stopIndex)
    if (nextStop !== stop) {
      setStop((prev) => (prev === stop ? nextStop : prev))
    }
    const nextFocused = relocated(focused, focusedIndex)
    if (nextFocused !== focused) {
      setFocused((prev) => (prev === focused ? nextFocused : prev))
    }
    const nextTarget = relocated(target, targetIndex)
    if (nextTarget !== target) {
      setTarget((prev) => (prev === target ? nextTarget : prev))
    }
  }, [stop, stopIndex, focused, focusedIndex, target, targetIndex, refocus])
  // After the effect above, which reads the rows as they were.
  useLayoutEffect(() => {
    itemsBefore.current = items
  }, [items])
  const tabStop = Math.max(0, stopIndex)
  const rowsTakeFocus = disabled && (!all || searchArrows)
  const pinned = useMemo(
    () =>
      [tabStop, focusedIndex, targetIndex, backIndex].filter(
        (index) => index >= 0 && index < count && (index < range.start || index >= range.end)
      ),
    [tabStop, focusedIndex, targetIndex, backIndex, count, range]
  )
  const drawn = useMemo(() => {
    const indexes = new Set([...pinned, ...carried])
    for (let index = range.start; index < Math.min(range.end, count); index++) {
      indexes.add(index)
    }
    return [...indexes].sort((a, b) => a - b)
  }, [pinned, carried, range, count])

  const quiet = target?.quiet === true
  const edge = target?.edge
  const focusTarget = useCallback(
    (node: HTMLElement | null) => {
      if (node) {
        focusBotItemRow(node, edge, rowsTakeFocus, quiet, searchArrows)
        setTarget(null)
      }
    },
    [quiet, edge, rowsTakeFocus, searchArrows]
  )
  const focusBack = useCallback(
    (node: HTMLElement | null) => {
      if (node) {
        focusBotItemBackRow(node, rowsTakeFocus)
        onBackFocused()
      }
    },
    [onBackFocused, rowsTakeFocus]
  )

  const focusEdge = useLatestHandler((edge: 'first' | 'last'): boolean => {
    const at = edge === 'first' ? 0 : items.length - 1
    const item = items[at]
    if (!item) {
      return false
    }
    setTarget({ uid: item.uid, at })
    return true
  })
  useLayoutEffect(() => {
    const el = container.current
    return searchArrows && el ? registerBotItemGroupFocus(el, focusEdge) : undefined
  }, [searchArrows, focusEdge])

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void =>
    handleBotItemRowsKeyDown(event, { all, disabled, searchArrows, items, setTarget })

  // A long group is a grid, the role assistive tech knows may be partly drawn: it says how many rows
  // there are and which one this is, and moves between rows with the arrows.
  return (
    <>
      <div
        ref={container}
        data-bot-item-group=""
        role={all ? 'list' : 'grid'}
        aria-label={label}
        aria-rowcount={all ? undefined : count}
        className="-mb-0.5"
        onKeyDown={onKeyDown}
        onFocus={(event) => {
          setFocusWithin(true)
          focusRecovery.onFocus(event)
        }}
        onBlur={(event) => {
          focusRecovery.onBlur(event)
          const left = groupFocusLeft(event)
          setFocusWithin(left === 'within')
          if (left === 'page') {
            setStop(null)
          }
        }}
      >
        {drawn.map((index, at) => {
          const item = items[index]!
          const gap = geometry.offset(index) - (at === 0 ? 0 : geometry.offset(drawn[at - 1]! + 1))
          return (
            <Fragment key={item.uid}>
              <BotItemRowsGap key="gap" height={gap} />
              <div
                key="row"
                role={all ? 'listitem' : 'row'}
                aria-rowindex={all ? undefined : index + 1}
                data-bot-item-index={index}
                data-bot-item-row={item.uid}
                data-bot-item-tall={tallKey[index] === '1' ? '' : undefined}
                tabIndex={rowsTakeFocus ? (!all && index === tabStop ? 0 : -1) : undefined}
                className="pb-0.5"
                ref={
                  index === targetIndex ? focusTarget : index === backIndex ? focusBack : undefined
                }
                // A short group draws and tabs every row, so focus moving through it needs no state.
                onFocus={() => {
                  if (all) {
                    return
                  }
                  const pick = { uid: item.uid, at: index }
                  // Focus moving between a row's own controls changes nothing here.
                  setFocused((prev) => (samePick(prev, pick) ? prev : pick))
                  setStop((prev) => (samePick(prev, pick) ? prev : pick))
                }}
                onBlur={(event) => {
                  // Focus going nowhere (the row removed, or a click on no control) keeps the row as the
                  // one holding focus, so a row leaving hands focus to the next.
                  if (
                    !all &&
                    document.hasFocus() &&
                    event.relatedTarget !== null &&
                    !event.currentTarget.contains(event.relatedTarget)
                  ) {
                    setFocused(null)
                  }
                }}
              >
                {/* The cell wraps the row at every size, so crossing into a grid remounts nothing. */}
                <div role={all ? undefined : 'gridcell'}>
                  {renderRow(rows[index]!, all || index === tabStop)}
                </div>
              </div>
            </Fragment>
          )
        })}
        <BotItemRowsGap
          height={geometry.total - (drawn.length ? geometry.offset(drawn.at(-1)! + 1) : 0)}
        />
      </div>
      {/* Shift+Tab from below the group lands here while focus is outside it: on to the last row. It
          takes back the section's gap it adds. */}
      {all || count === 0 || disabled ? null : (
        <div
          className="-mt-0.5"
          tabIndex={focusWithin ? -1 : 0}
          onFocus={() => setTarget({ uid: items[count - 1]!.uid, at: count - 1, edge: 'last' })}
        />
      )}
    </>
  )
}

/** Rows not drawn, as their height. Never what the browser keeps in view: it keeps a drawn row. */
const BotItemRowsGap = ({ height }: { height: number }): React.JSX.Element | null =>
  height > 0 ? <div aria-hidden className="[overflow-anchor:none]" style={{ height }} /> : null
