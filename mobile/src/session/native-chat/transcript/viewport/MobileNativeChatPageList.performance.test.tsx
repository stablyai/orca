// #62045 (STA-25559): scrolling down a long phone chat re-summed every hidden row below the window
// on each 36-row step and ran the disclosure resolver even for rows with known measured heights.
import { createElement, useLayoutEffect } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ScrollViewProps } from 'react-native'
import {
  createRowHeightsState,
  setMeasuredRowHeight,
  sumBottomSpacerHeight,
  syncRowHeights,
  syncViewportWidth,
  type ResolveRowDisclosure,
  type RowHeightsState
} from './mobile-native-chat-row-heights'
import { forgetMobileNativeChatPlace } from './use-mobile-native-chat-place-keeper'
import { stepMobileNativeChatWindow } from './mobile-native-chat-windowing'
import {
  createFakePageListScroller,
  extractPageListLayout,
  makeChatTestMessage,
  PageListTestHarness,
  PageListTestRow,
  type FakePageListScroller
} from './mobile-native-chat-page-list-test-fake'

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))

const VIEW = 800
const ROW_HEIGHT = 60

let activeScroller: FakePageListScroller | null = null
let activeOnScroll: ScrollViewProps['onScroll']

vi.mock('./MobileNativeChatPageScroll', () => ({
  MobileNativeChatPageScroll: ({
    ref,
    children,
    onScroll
  }: ScrollViewProps & { ref?: React.Ref<{ getScrollableNode: () => unknown }> }) => {
    activeOnScroll = onScroll
    const handle = { getScrollableNode: () => activeScroller, getInnerViewNode: () => null }
    if (typeof ref === 'function') {
      ref(handle)
    } else if (ref && 'current' in ref) {
      ref.current = handle
    }
    // Sync the fake DOM geometry before MobileNativeChatPageList's useLayoutEffect reads it, matching real browser layout.
    useLayoutEffect(() => {
      if (!activeScroller) {
        return
      }
      const { drawnIds, spacerHeight } = extractPageListLayout(children)
      activeScroller.syncLayout(drawnIds, spacerHeight)
    })
    return createElement('ScrollView', null, children)
  }
}))

function readLayout(renderer: ReactTestRenderer): { drawnIds: string[]; spacerHeight: number } {
  const drawnIds = renderer.root.findAllByType(PageListTestRow).map((node) => String(node.props.id))
  const spacers = renderer.root.findAll(
    (node) => node.type === 'div' && 'data-chat-bottom-spacer' in node.props
  )
  const spacerHeight = spacers.length > 0 ? Number(spacers[0]!.props.style?.height ?? 0) : 0
  return { drawnIds, spacerHeight }
}

let renderer: ReactTestRenderer | null = null
const scopes = new Set<string>()

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-09T21:00:00Z'))
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  activeScroller = null
  activeOnScroll = undefined
  for (const scope of scopes) {
    forgetMobileNativeChatPlace(scope)
  }
  scopes.clear()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('avoids quadratic suffix disclosure scans when scrolling up and down an 1,824-row chat', () => {
  const scope = 'perf-scroll-1824'
  scopes.add(scope)
  const totalRows = 1_824
  const rows = Array.from({ length: totalRows }, (_, i) => makeChatTestMessage(`m${i}`))
  const heightOf = (id: string) => (Number(id.slice(1)) % 10 === 0 ? 0 : ROW_HEIGHT)
  const scroller = createFakePageListScroller({
    viewHeight: VIEW,
    heightOf,
    getOnScroll: () => activeOnScroll
  })
  activeScroller = scroller

  let resolveCalls = 0
  const resolveRow: ResolveRowDisclosure = (index) => {
    resolveCalls += 1
    return {
      foldedAway: index % 10 === 0,
      joinsWorkRun: false,
      turnStatus: null,
      reasoningExpanded: false,
      userMessageOpen: false
    }
  }

  // Open at the tail; only the opening window is drawn and nothing is hidden below.
  scroller.syncLayout(
    rows.slice(totalRows - 24).map((r) => r.id),
    0
  )
  act(() => {
    renderer = create(<PageListTestHarness scope={scope} rows={rows} resolveRow={resolveRow} />)
  })

  const syncFromDom = () => {
    const layout = readLayout(renderer!)
    scroller.syncLayout(layout.drawnIds, layout.spacerHeight)
    return layout
  }
  syncFromDom()

  // Scroll all the way up to row 0 so rows below the viewport are trimmed and measured into heights.
  for (let guard = 0; guard < 220; guard += 1) {
    const layout = syncFromDom()
    if (layout.drawnIds[0] === 'm0') {
      break
    }
    act(() => {
      scroller.scrollTop = -(scroller.scrollHeight - VIEW)
      scroller.triggerScroll()
      vi.advanceTimersByTime(20)
    })
  }

  const hiddenHeightFrom = (from: number, to = totalRows) => {
    if (from >= to) {
      return 0
    }
    const foldedCount = Math.floor((to - 1) / 10) - Math.floor((from - 1) / 10)
    return (to - from - foldedCount) * ROW_HEIGHT
  }

  const topLayout = syncFromDom()
  expect(topLayout.drawnIds[0]).toBe('m0')
  const topLast = Number(topLayout.drawnIds.at(-1)!.slice(1)) + 1
  expect(topLayout.spacerHeight).toBe(hiddenHeightFrom(topLast))
  const upwardResolveCalls = resolveCalls

  // Now scroll all the way back down to the tail in 36-row window steps.
  resolveCalls = 0
  let downwardSteps = 0
  for (let guard = 0; guard < 120; guard += 1) {
    const layout = syncFromDom()
    const currentLast = Number(layout.drawnIds.at(-1)!.slice(1)) + 1
    expect(layout.spacerHeight).toBe(hiddenHeightFrom(currentLast))
    if (layout.spacerHeight === 0 && layout.drawnIds.at(-1) === `m${totalRows - 1}`) {
      break
    }
    downwardSteps += 1
    act(() => {
      // Position viewport near the bottom of currently drawn rows so each step extends the window by <= 36 rows.
      scroller.scrollTop = -layout.spacerHeight + 10
      scroller.triggerScroll()
      vi.advanceTimersByTime(350)
    })
  }

  const bottomLayout = syncFromDom()
  expect(bottomLayout.spacerHeight).toBe(0)
  expect(bottomLayout.drawnIds.at(-1)).toBe(`m${totalRows - 1}`)
  expect(downwardSteps).toBe(37)

  // Before the fix: upwardResolveCalls = 159,660 and downwardResolveCalls = 63,864.
  // After the fix: upward trimming resolves each hidden row once and downward steps do 0 resolver calls.
  expect(upwardResolveCalls).toBe(1_739)
  expect(resolveCalls).toBe(0)
})

it('invalidates cached suffix sums across re-measurements, disclosure toggles, prepends, appends, width clears, and layout switches', () => {
  const baseRows = Array.from({ length: 10 }, (_, i) => makeChatTestMessage(`m${i}`))
  const baseKeys = baseRows.map((r) => r.id)
  const state = createRowHeightsState('inv', '1:default:normal')
  const makeResolver =
    (folded: ReadonlySet<number>): ResolveRowDisclosure =>
    (i) => ({
      foldedAway: folded.has(i),
      joinsWorkRun: false,
      turnStatus: null,
      reasoningExpanded: false,
      userMessageOpen: false
    })

  // Seed measured heights: m5 = 100, m6 = 0 (folded), m7 = 140 (avg fallback = 120).
  const fold6 = makeResolver(new Set([6]))
  setMeasuredRowHeight(state, 'm5', { height: 100, item: baseRows[5]!, state: 0 }, 5)
  setMeasuredRowHeight(state, 'm6', { height: 0, item: baseRows[6]!, state: 1 }, 6)
  setMeasuredRowHeight(state, 'm7', { height: 140, item: baseRows[7]!, state: 0 }, 7)

  // Hidden [5..9]: m5(100) + m6(0) + m7(140) + m8(fallback 120) + m9(fallback 120) = 480.
  expect(sumBottomSpacerHeight(baseKeys, baseRows, 5, state, fold6)).toBe(480)
  // Moving `last` down to 7 hits cache: m7(140) + m8(120) + m9(120) = 380.
  expect(sumBottomSpacerHeight(baseKeys, baseRows, 7, state, fold6)).toBe(380)

  // Re-measuring m7 inside the built suffix under the SAME resolver must invalidate builtFrom in place.
  // Without builtFrom invalidation this would return stale 540 (240 measured + 2 * 150 fallback) instead of 600.
  setMeasuredRowHeight(state, 'm7', { height: 200, item: baseRows[7]!, state: 0 }, 7)
  expect(sumBottomSpacerHeight(baseKeys, baseRows, 5, state, fold6)).toBe(600)

  // Disclosure toggle: expand m6 and fold m7 -> m5(100) + m6(fallback 150) + m7(0) + m8(150) + m9(150) = 550.
  const fold7 = makeResolver(new Set([7]))
  expect(sumBottomSpacerHeight(baseKeys, baseRows, 5, state, fold7)).toBe(550)

  // Prepending 2 older rows shifts indices by +2 (m6 is now index 8, folded; fallback stays 150).
  const prependedRows = [makeChatTestMessage('p0'), makeChatTestMessage('p1'), ...baseRows]
  const prependedKeys = prependedRows.map((r) => r.id)
  const fold8 = makeResolver(new Set([8]))
  expect(sumBottomSpacerHeight(prependedKeys, prependedRows, 7, state, fold8)).toBe(600)

  // Appending 1 unmeasured row adds 1 * fallback(150) -> 750.
  const appendedRows = [...prependedRows, makeChatTestMessage('m10')]
  const appendedKeys = appendedRows.map((r) => r.id)
  expect(sumBottomSpacerHeight(appendedKeys, appendedRows, 7, state, fold8)).toBe(750)

  // Viewport width change clears measured heights and reverts unmeasured non-folded rows to default 88px (5 * 88 = 440).
  const motion = { scope: 'inv', top: 0, dir: 'idle' as const, width: 390 }
  let invalidated = 0
  syncViewportWidth(motion, 780, { rowHeights: state, last: 7, n: appendedKeys.length }, () => {
    invalidated += 1
  })
  expect(invalidated).toBe(1)
  expect(sumBottomSpacerHeight(appendedKeys, appendedRows, 7, state, fold8)).toBe(440)

  // Switching layoutKey creates a fresh height state with default fallback (2 * 88 = 176).
  const ref: { current: RowHeightsState | null } = { current: state }
  const switched = syncRowHeights(ref, 'inv', '1.2:default:normal')
  expect(switched).not.toBe(state)
  expect(sumBottomSpacerHeight(baseKeys, baseRows, 8, switched, fold6)).toBe(176)
})

it('draws 4 never-measured rows per frame on a moving iPhone until their spacer shows, then 12', () => {
  vi.stubGlobal('navigator', {
    userAgent: 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Safari/604.1'
  })
  const rows = Array.from({ length: 100 }, (_, i) => makeChatTestMessage(`m${i}`))
  const keys = rows.map((row) => row.id)
  const scroller = createFakePageListScroller({
    viewHeight: VIEW,
    initialKeys: keys.slice(0, 24),
    initialHeights: Array(24).fill(100)
  })
  const cur = {
    first: 0,
    last: 24,
    opening: 76,
    rows,
    keys,
    indexOf: new Map(keys.map((key, at) => [key, at])),
    rowHeights: createRowHeightsState('step', '')
  }
  scroller.scrollTop = -200
  const step = (resting: boolean) =>
    stepMobileNativeChatWindow(scroller, cur, false, 'down', resting)
  expect(step(false)).toMatchObject({ nextLast: 28, canYield: true })
  expect(step(true)).toMatchObject({ nextLast: 36, canYield: false })
  scroller.scrollTop = 0
  expect(step(false)).toMatchObject({ nextLast: 36, canYield: false })
})
