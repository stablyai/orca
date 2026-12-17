// @vitest-environment happy-dom

import { Activity, useLayoutEffect, useRef } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { act, render } from '@testing-library/react'
import { useVirtualizer, type VirtualItem, type Virtualizer } from '@tanstack/react-virtual'
import { bumpMermaidViewEpoch } from '@/components/editor/diagrams/mermaid-view-epoch'
import {
  measureNativeChatRowElement,
  mermaidDiagramCountChanged,
  rowWidthChanged,
  syncVirtualizerKeptRowSizesOnSwap,
  useNativeChatKeptRowSizesEffects,
  type KeptRowSizes
} from './use-native-chat-kept-row-sizes'
import {
  measureExactRowElementHeight,
  useBoundedVirtualizerRowMeasure
} from './use-native-chat-row-measure'
import {
  MAX_RETIRED_NATIVE_CHAT_MEASUREMENTS,
  useNativeChatRetiredMeasurements
} from './use-native-chat-retired-measurements'

type FakeVirtualizer = {
  scrollRect: { width: number; height: number } | null
  itemSizeCache: Map<VirtualItem['key'], number>
  measurementsCache: VirtualItem[]
  options: {
    useCachedMeasurements: boolean
    getItemKey: (index: number) => VirtualItem['key']
    horizontal: boolean
  }
  indexFromElement: (el: Element) => number
  getVirtualItems: () => VirtualItem[]
  measure: ReturnType<typeof vi.fn>
  takeSnapshot: () => VirtualItem[]
  getTotalSize: () => number
  resizeItem: ReturnType<typeof vi.fn>
  scrollToOffset: ReturnType<typeof vi.fn>
  setVirtualItems: (next: VirtualItem[]) => void
}

function asVirtualizer(fake: FakeVirtualizer): Virtualizer<HTMLDivElement, Element> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements every Virtualizer field read by kept-row-sizes helpers
  return fake as unknown as Virtualizer<HTMLDivElement, Element>
}

function makeResizeEntry(blockSize: number, inlineSize = 800): ResizeObserverEntry {
  const entry = { borderBoxSize: [{ blockSize, inlineSize }] }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: row measurements read only entry.borderBoxSize[0]
  return entry as unknown as ResizeObserverEntry
}

function makeItem(index: number, key: string, size: number): VirtualItem {
  return {
    key,
    index,
    start: index * size,
    end: (index + 1) * size,
    size,
    lane: 0
  }
}

function createFakeVirtualizer(initialItems: VirtualItem[]): FakeVirtualizer {
  const itemSizeCache = new Map<VirtualItem['key'], number>(
    initialItems.map((item) => [item.key, item.size])
  )
  let currentItems = initialItems.slice()
  return {
    scrollRect: null,
    itemSizeCache,
    measurementsCache: initialItems.slice(),
    options: {
      useCachedMeasurements: false,
      getItemKey: (index) => currentItems[index]?.key ?? `row-${index}`,
      horizontal: false
    },
    indexFromElement: (el) => Number(el.getAttribute('data-index') ?? '0'),
    getVirtualItems: () => currentItems,
    measure: vi.fn(() => {
      itemSizeCache.clear()
    }),
    takeSnapshot: () => currentItems.slice(),
    getTotalSize: () => 0,
    resizeItem: vi.fn(),
    scrollToOffset: vi.fn(),
    setVirtualItems(next: VirtualItem[]) {
      currentItems = next
    }
  }
}

function RetiredHarness({
  itemKeys,
  virtualizer,
  transcriptKey
}: {
  itemKeys: readonly string[]
  virtualizer: FakeVirtualizer
  transcriptKey: string
}): null {
  useNativeChatRetiredMeasurements({
    itemKeys,
    virtualizer: asVirtualizer(virtualizer),
    transcriptKey
  })
  return null
}

function Harness({
  virtualizer,
  transcriptKey,
  kept,
  keepRows,
  virtualItems,
  width = 800
}: {
  virtualizer: FakeVirtualizer
  transcriptKey: string
  kept: KeptRowSizes | undefined
  keepRows: (value: KeptRowSizes | undefined) => void
  virtualItems: VirtualItem[]
  width?: number
}): null {
  const handle = asVirtualizer(virtualizer)
  // Stands in for TanStack's `_willUpdate` layout effect, which fills `scrollRect` before ours run.
  useLayoutEffect(() => {
    virtualizer.scrollRect = { width, height: 600 }
  })
  syncVirtualizerKeptRowSizesOnSwap(handle, transcriptKey, kept)
  useNativeChatKeptRowSizesEffects({
    kept,
    keepRows,
    transcriptKey,
    virtualizer: handle,
    virtualItems
  })
  return null
}

describe('use-native-chat-kept-row-sizes invariants', () => {
  it('ignores hidden and zero-width reads between visible row measurements', () => {
    const virtualizer = createFakeVirtualizer([makeItem(0, 'row', 120)])
    const handle = asVirtualizer(virtualizer)
    let height = 120
    const measure = (width: number): boolean => {
      const size = measureNativeChatRowElement(
        document.createElement('div'),
        makeResizeEntry(++height, width),
        handle
      )
      virtualizer.itemSizeCache.set('row', size)
      return rowWidthChanged(handle, 'row')
    }
    expect(measure(900)).toBe(false)
    expect(measure(0)).toBe(false)
    virtualizer.options.useCachedMeasurements = true
    expect(measure(750)).toBe(false)
    virtualizer.options.useCachedMeasurements = false
    expect(measure(900)).toBe(false)
    expect(measure(750)).toBe(true)
    expect(measure(750)).toBe(false)
  })

  it('validates kept heights once per transcriptKey and never wipes live sizes on Activity reveal', () => {
    const initialRows = [makeItem(0, 'r0', 120), makeItem(1, 'r1', 140)]
    const kept: KeptRowSizes = { width: 800, rows: initialRows }
    const virtualizer = createFakeVirtualizer(initialRows)
    const keepRows = vi.fn()

    const { rerender } = render(
      <Activity mode="visible">
        <Harness
          virtualizer={virtualizer}
          transcriptKey="chat-a"
          kept={kept}
          keepRows={keepRows}
          virtualItems={initialRows}
        />
      </Activity>
    )
    expect(virtualizer.measure).not.toHaveBeenCalled()

    for (const row of initialRows) {
      const el = document.createElement('div')
      el.setAttribute('data-index', String(row.index))
      measureNativeChatRowElement(el, makeResizeEntry(row.size), asVirtualizer(virtualizer))
    }

    const scrolledRows = [makeItem(2, 'r2', 160), makeItem(3, 'r3', 180)]
    virtualizer.itemSizeCache.set('r2', 160)
    virtualizer.itemSizeCache.set('r3', 180)
    virtualizer.setVirtualItems(scrolledRows)

    rerender(
      <Activity mode="hidden">
        <Harness
          virtualizer={virtualizer}
          transcriptKey="chat-a"
          kept={kept}
          keepRows={keepRows}
          virtualItems={scrolledRows}
        />
      </Activity>
    )
    rerender(
      <Activity mode="visible">
        <Harness
          virtualizer={virtualizer}
          transcriptKey="chat-a"
          kept={kept}
          keepRows={keepRows}
          virtualItems={scrolledRows}
        />
      </Activity>
    )

    expect(virtualizer.measure).not.toHaveBeenCalled()
    expect(virtualizer.itemSizeCache.get('r2')).toBe(160)
    expect(virtualizer.itemSizeCache.get('r3')).toBe(180)
  })

  it("keeps a row's fractional height, and the cached one while hidden", () => {
    const virtualizer = createFakeVirtualizer([makeItem(0, 'r0', 25)])
    const el = document.createElement('div')
    el.setAttribute('data-index', '0')

    const size = measureNativeChatRowElement(
      el,
      makeResizeEntry(25.125),
      asVirtualizer(virtualizer)
    )
    expect(size).toBe(25.125)

    virtualizer.itemSizeCache.set('r0', size)
    virtualizer.options.useCachedMeasurements = true
    expect(measureNativeChatRowElement(el, makeResizeEntry(0), asVirtualizer(virtualizer))).toBe(
      25.125
    )
  })

  it('drops unmeasured seeded rows that leave the visible range before ResizeObserver fires', () => {
    const seededRows = [makeItem(0, 'r0', 120), makeItem(1, 'r1', 140)]
    const kept: KeptRowSizes = { width: 800, rows: seededRows }
    const virtualizer = createFakeVirtualizer(seededRows)
    const keepRows = vi.fn()

    const { rerender } = render(
      <Harness
        virtualizer={virtualizer}
        transcriptKey="chat-b"
        kept={kept}
        keepRows={keepRows}
        virtualItems={seededRows}
      />
    )
    expect(virtualizer.measure).not.toHaveBeenCalled()

    const shiftedRows = [makeItem(1, 'r1', 140), makeItem(2, 'r2', 100)]
    virtualizer.setVirtualItems(shiftedRows)
    rerender(
      <Harness
        virtualizer={virtualizer}
        transcriptKey="chat-b"
        kept={kept}
        keepRows={keepRows}
        virtualItems={shiftedRows}
      />
    )

    expect(virtualizer.measure).toHaveBeenCalledTimes(1)
    expect(virtualizer.itemSizeCache.has('r0')).toBe(false)
  })

  it('saves the latest measured height and width together on swap and excludes unverified seeds', () => {
    const chatARows = [makeItem(0, 'a0', 110), makeItem(1, 'a1', 130)]
    const chatBRows = [makeItem(0, 'b0', 200)]
    const virtualizer = createFakeVirtualizer(chatARows)
    const keepRows = vi.fn()

    const { rerender } = render(
      <Harness
        virtualizer={virtualizer}
        transcriptKey="chat-a"
        kept={{ width: 800, rows: chatARows }}
        keepRows={keepRows}
        virtualItems={chatARows}
      />
    )

    const el0 = document.createElement('div')
    el0.setAttribute('data-index', '0')
    // ResizeObserver updated the height cache before React committed another visible range.
    const size = measureNativeChatRowElement(
      el0,
      makeResizeEntry(150, 726),
      asVirtualizer(virtualizer)
    )
    virtualizer.itemSizeCache.set('a0', size)

    virtualizer.setVirtualItems(chatBRows)
    rerender(
      <Harness
        virtualizer={virtualizer}
        transcriptKey="chat-b"
        kept={{ width: 800, rows: chatBRows }}
        keepRows={keepRows}
        virtualItems={chatBRows}
      />
    )

    expect(keepRows).toHaveBeenCalledWith({
      width: 800,
      rows: [{ ...chatARows[0], size: 150, end: 150, measuredWidth: 726 }]
    })
    expect(virtualizer.itemSizeCache.get('b0')).toBe(200)
  })

  it.each([100, 1000])(
    'saves only the bounded visible rows on swap even with %i measured history rows and reuses them on reopen',
    (historyCount) => {
      const allMeasured = Array.from({ length: historyCount }, (_, index) =>
        makeItem(index, `a${index}`, 100 + (index % 50))
      )
      const visibleA = allMeasured.slice(historyCount - 5)
      const visibleB = [makeItem(0, 'b0', 180)]
      const virtualizer = createFakeVirtualizer(visibleA)
      virtualizer.measurementsCache = allMeasured.slice()
      for (const row of allMeasured) {
        virtualizer.itemSizeCache.set(row.key, row.size)
      }
      let savedForA: KeptRowSizes | undefined
      const keepRowsA = vi.fn((value: KeptRowSizes | undefined) => {
        savedForA = value
      })
      const keepRowsB = vi.fn()

      const { rerender } = render(
        <Harness
          virtualizer={virtualizer}
          transcriptKey="chat-a"
          kept={undefined}
          keepRows={keepRowsA}
          virtualItems={visibleA}
        />
      )

      // Swap A -> B: only the 5 visible rows of A are saved, not all 100/1000 measured history rows.
      virtualizer.setVirtualItems(visibleB)
      rerender(
        <Harness
          virtualizer={virtualizer}
          transcriptKey="chat-b"
          kept={undefined}
          keepRows={keepRowsB}
          virtualItems={visibleB}
        />
      )
      expect(savedForA?.rows).toHaveLength(5)
      expect(savedForA?.rows.map((r) => r.key)).toEqual(visibleA.map((r) => r.key))

      // Reopen A: all 5 saved rows match the mounted visible range and are reused without calling measure().
      virtualizer.measure.mockClear()
      virtualizer.setVirtualItems(visibleA)
      rerender(
        <Harness
          virtualizer={virtualizer}
          transcriptKey="chat-a"
          kept={savedForA}
          keepRows={keepRowsA}
          virtualItems={visibleA}
        />
      )
      expect(virtualizer.measure).not.toHaveBeenCalled()
      for (const row of visibleA) {
        expect(virtualizer.itemSizeCache.get(row.key)).toBe(row.size)
      }
    }
  )

  it('keeps saved heights on a fresh mount at the same width and drops them at a new width', () => {
    const rows = [makeItem(0, 'r0', 120), makeItem(1, 'r1', 140)]
    let saved: KeptRowSizes | undefined
    const keepRows = vi.fn((value: KeptRowSizes | undefined) => {
      saved = value
    })
    const source = createFakeVirtualizer(rows)
    const first = render(
      <Harness
        virtualizer={source}
        transcriptKey="chat-a"
        kept={undefined}
        keepRows={keepRows}
        virtualItems={rows}
      />
    )
    for (const row of rows) {
      const el = document.createElement('div')
      el.dataset.index = String(row.index)
      measureNativeChatRowElement(el, makeResizeEntry(row.size, 750), asVirtualizer(source))
    }
    first.unmount()
    expect(saved).toEqual({ width: 800, rows: rows.map((row) => ({ ...row, measuredWidth: 750 })) })

    // A fresh virtualizer (e.g. after the chat unloaded) starts with only the saved rows cached.
    const sameWidth = createFakeVirtualizer(rows)
    render(
      <Harness
        virtualizer={sameWidth}
        transcriptKey="chat-a"
        kept={saved}
        keepRows={keepRows}
        virtualItems={rows}
      />
    )
    expect(sameWidth.measure).not.toHaveBeenCalled()
    expect(sameWidth.itemSizeCache.get('r0')).toBe(120)
    expect(sameWidth.itemSizeCache.get('r1')).toBe(140)
    const el = document.createElement('div')
    measureNativeChatRowElement(el, makeResizeEntry(120, 750), asVirtualizer(sameWidth))
    expect(rowWidthChanged(asVirtualizer(sameWidth), 'r0')).toBe(false)
    el.dataset.index = '1'
    measureNativeChatRowElement(el, makeResizeEntry(110, 780), asVirtualizer(sameWidth))
    expect(rowWidthChanged(asVirtualizer(sameWidth), 'r1')).toBe(true)

    const newWidth = createFakeVirtualizer(rows)
    render(
      <Harness
        virtualizer={newWidth}
        transcriptKey="chat-a"
        kept={saved}
        keepRows={keepRows}
        virtualItems={rows}
        width={640}
      />
    )
    expect(newWidth.measure).toHaveBeenCalledTimes(1)
    measureNativeChatRowElement(el, makeResizeEntry(165, 590), asVirtualizer(newWidth))
    expect(rowWidthChanged(asVirtualizer(newWidth), 'r1')).toBe(false)
  })

  it('saves row sizes at the scroll rect width on hide and unmount', () => {
    const rows = [makeItem(0, 'r0', 120)]
    const virtualizer = createFakeVirtualizer(rows)
    const keepRows = vi.fn()
    const renderChat = (mode: 'visible' | 'hidden'): React.JSX.Element => (
      <Activity mode={mode}>
        <Harness
          virtualizer={virtualizer}
          transcriptKey="chat-a"
          kept={undefined}
          keepRows={keepRows}
          virtualItems={rows}
        />
      </Activity>
    )
    const { rerender, unmount } = render(renderChat('visible'))
    rerender(renderChat('hidden'))
    expect(keepRows).toHaveBeenLastCalledWith({ width: 800, rows })
    rerender(renderChat('visible'))
    unmount()
    expect(keepRows).toHaveBeenCalledTimes(2)
    expect(keepRows).toHaveBeenLastCalledWith({ width: 800, rows })
  })

  it('drops row measurement baselines when the virtualizer swaps transcripts', () => {
    const chatARows = [makeItem(0, 'a0', 80)]
    const chatBRows = [makeItem(0, 'a0', 120)]
    const virtualizer = createFakeVirtualizer(chatARows)
    const handle = asVirtualizer(virtualizer)
    const keepRows = vi.fn()
    const renderChat = (transcriptKey: string, rows: VirtualItem[]): React.JSX.Element => (
      <Harness
        virtualizer={virtualizer}
        transcriptKey={transcriptKey}
        kept={{ width: 800, rows }}
        keepRows={keepRows}
        virtualItems={rows}
      />
    )

    const { rerender } = render(renderChat('chat-a', chatARows))
    const rowEl = document.createElement('div')
    rowEl.setAttribute('data-index', '0')
    measureNativeChatRowElement(rowEl, makeResizeEntry(80), handle)
    rowEl.innerHTML = '<div class="mermaid-block"><svg></svg></div>'
    bumpMermaidViewEpoch()
    measureNativeChatRowElement(rowEl, makeResizeEntry(320, 650), handle)
    expect(mermaidDiagramCountChanged(handle, 'a0')).toBe(true)
    expect(rowWidthChanged(handle, 'a0')).toBe(true)

    virtualizer.setVirtualItems(chatBRows)
    rerender(renderChat('chat-b', chatBRows))
    expect(mermaidDiagramCountChanged(handle, 'a0')).toBe(false)
    measureNativeChatRowElement(rowEl, makeResizeEntry(100, 750), handle)
    expect(rowWidthChanged(handle, 'a0')).toBe(false)
  })

  it('prunes retired row measurements on compaction while retaining active ones', () => {
    const rows = [makeItem(0, 'keep-0', 80), makeItem(1, 'retired-0', 80)]
    const virtualizer = createFakeVirtualizer(rows)
    const handle = asVirtualizer(virtualizer)

    for (const row of rows) {
      const el = document.createElement('div')
      el.setAttribute('data-index', String(row.index))
      measureNativeChatRowElement(el, makeResizeEntry(80), handle)
      el.innerHTML = '<div class="mermaid-block"><svg></svg></div>'
      bumpMermaidViewEpoch()
      measureNativeChatRowElement(el, makeResizeEntry(320, 650), handle)
    }
    expect(mermaidDiagramCountChanged(handle, 'keep-0')).toBe(true)
    expect(mermaidDiagramCountChanged(handle, 'retired-0')).toBe(true)

    const initialKeys = [
      'keep-0',
      'retired-0',
      ...Array.from({ length: MAX_RETIRED_NATIVE_CHAT_MEASUREMENTS - 1 }, (_, i) => `old-${i}`)
    ]
    const { rerender } = render(
      <RetiredHarness itemKeys={initialKeys} virtualizer={virtualizer} transcriptKey="chat-a" />
    )
    rerender(
      <RetiredHarness itemKeys={['keep-0']} virtualizer={virtualizer} transcriptKey="chat-a" />
    )

    expect(virtualizer.measure).not.toHaveBeenCalled()
    expect(virtualizer.resizeItem).not.toHaveBeenCalled()
    expect(virtualizer.itemSizeCache.has('retired-0')).toBe(false)
    expect(virtualizer.itemSizeCache.get('keep-0')).toBe(80)
    expect(mermaidDiagramCountChanged(handle, 'retired-0')).toBe(false)
    expect(mermaidDiagramCountChanged(handle, 'keep-0')).toBe(true)
    const returning = document.createElement('div')
    returning.dataset.index = '1'
    measureNativeChatRowElement(returning, makeResizeEntry(120, 800), handle)
    expect(rowWidthChanged(handle, 'retired-0')).toBe(false)
    returning.dataset.index = '0'
    measureNativeChatRowElement(returning, makeResizeEntry(120, 800), handle)
    expect(rowWidthChanged(handle, 'keep-0')).toBe(true)
  })

  it('keeps fractional CSS pixel height on ref-mount reads without ResizeObserver entry (Windows fractional DPI)', () => {
    const virtualizer = createFakeVirtualizer([])
    const handle = asVirtualizer(virtualizer)
    const el = document.createElement('div')
    el.setAttribute('data-index', '0')
    Object.defineProperty(el, 'offsetHeight', { value: 52, configurable: true })
    el.getBoundingClientRect = () => ({
      height: 52.4,
      width: 800,
      top: 0,
      left: 0,
      right: 800,
      bottom: 52.4,
      x: 0,
      y: 0,
      toJSON: () => ({})
    })
    expect(measureExactRowElementHeight(el, undefined, handle)).toBe(52.4)
    expect(measureNativeChatRowElement(el, undefined, handle)).toBe(52.4)

    // Ancestor zoom-in-[0.985] scale transform is undone so ref-mount matches ResizeObserver borderBoxSize.
    const scroller = document.createElement('div')
    Object.defineProperty(scroller, 'offsetHeight', { value: 400, configurable: true })
    scroller.getBoundingClientRect = () => ({
      height: 394,
      width: 800,
      top: 0,
      left: 0,
      right: 800,
      bottom: 394,
      x: 0,
      y: 0,
      toJSON: () => ({})
    })
    const scaledVirtualizer = { ...createFakeVirtualizer([]), scrollElement: scroller }
    el.getBoundingClientRect = () => ({
      height: 52.4 * 0.985,
      width: 800,
      top: 0,
      left: 0,
      right: 800,
      bottom: 52.4 * 0.985,
      x: 0,
      y: 0,
      toJSON: () => ({})
    })
    expect(
      measureExactRowElementHeight(el, undefined, asVirtualizer(scaledVirtualizer))
    ).toBeCloseTo(52.4, 5)
  })

  it('keeps nested sibling virtualizers synchronous on Commit #1 while bounding multi-commit cascades against React #185', async () => {
    vi.useFakeTimers()
    try {
      // Nested child virtualizers in Commit #1 must not prematurely trip the 16-commit cap.
      let childSyncMeasured = 0
      let outerSyncMeasured = 0
      function ChildRow() {
        const scrollRef = useRef<HTMLDivElement | null>(null)
        const v = useVirtualizer({
          count: 1,
          getScrollElement: () => scrollRef.current,
          estimateSize: () => 26,
          measureElement: () => {
            childSyncMeasured += 1
            return 26
          },
          observeElementRect: (_inst, cb) => {
            cb({ width: 400, height: 26 })
            return () => {}
          },
          observeElementOffset: (_inst, cb) => {
            cb(0, false)
            return () => {}
          }
        })
        const measureChild = useBoundedVirtualizerRowMeasure(v)
        return (
          <div ref={scrollRef}>
            {v.getVirtualItems().map((item) => (
              <div key={item.key} data-index={item.index} ref={measureChild} />
            ))}
          </div>
        )
      }
      function OuterWithNestedChildren() {
        const scrollRef = useRef<HTMLDivElement | null>(null)
        const v = useVirtualizer({
          count: 20,
          getScrollElement: () => scrollRef.current,
          estimateSize: () => 26,
          measureElement: () => {
            outerSyncMeasured += 1
            return 26
          },
          observeElementRect: (_inst, cb) => {
            cb({ width: 800, height: 1200 })
            return () => {}
          },
          observeElementOffset: (_inst, cb) => {
            cb(0, false)
            return () => {}
          }
        })
        const measureOuter = useBoundedVirtualizerRowMeasure(v)
        return (
          <div ref={scrollRef}>
            {v.getVirtualItems().map((item) => (
              <div key={item.key} data-index={item.index} ref={measureOuter}>
                <ChildRow />
              </div>
            ))}
          </div>
        )
      }
      const nested = render(<OuterWithNestedChildren />)
      expect(outerSyncMeasured).toBe(20)
      expect(childSyncMeasured).toBe(20)
      expect(vi.getTimerCount()).toBe(0)
      nested.unmount()

      // Clear microtask burst reset before cascade assertion.
      await act(async () => {
        await Promise.resolve()
      })

      let measuredCount = 0
      function CascadeList() {
        const scrollRef = useRef<HTMLDivElement | null>(null)
        const virtualizer = useVirtualizer({
          count: 160,
          getScrollElement: () => scrollRef.current,
          estimateSize: () => 1500,
          overscan: 0,
          anchorTo: 'end',
          measureElement: () => 2,
          observeElementRect: (_inst, cb) => {
            cb({ width: 800, height: 1200 })
            return () => {}
          },
          observeElementOffset: (_inst, cb) => {
            cb(0, false)
            return () => {}
          }
        })
        const measureRow = useBoundedVirtualizerRowMeasure(virtualizer)
        measuredCount = virtualizer.itemSizeCache.size
        return (
          <div ref={scrollRef} style={{ height: 1200, overflow: 'auto' }}>
            <div style={{ height: virtualizer.getTotalSize() }}>
              {virtualizer.getVirtualItems().map((item) => (
                <div key={item.key} data-index={item.index} ref={measureRow}>
                  {item.index}
                </div>
              ))}
            </div>
          </div>
        )
      }
      const { rerender, unmount } = render(<CascadeList />)
      rerender(<CascadeList />)
      let waves = 0
      while (vi.getTimerCount() > 0 && waves < 25) {
        waves += 1
        await act(async () => {
          vi.runOnlyPendingTimers()
        })
      }
      expect(waves).toBeGreaterThan(0)
      expect(vi.getTimerCount()).toBe(0)
      expect(measuredCount).toBe(160)
      unmount()
    } finally {
      vi.useRealTimers()
    }
  })
})
