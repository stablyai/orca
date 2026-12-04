// @vitest-environment happy-dom

import { Activity, useRef } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import type { VirtualItem, Virtualizer } from '@tanstack/react-virtual'
import { bumpMermaidViewEpoch } from '@/components/editor/diagrams/mermaid-view-epoch'
import {
  measureNativeChatRowElement,
  mermaidDiagramCountChanged,
  syncVirtualizerKeptRowSizesOnSwap,
  useNativeChatKeptRowSizesEffects,
  type KeptRowSizes
} from './use-native-chat-kept-row-sizes'
import {
  MAX_RETIRED_NATIVE_CHAT_MEASUREMENTS,
  useNativeChatRetiredMeasurements
} from './use-native-chat-retired-measurements'

type FakeVirtualizer = {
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

function makeResizeEntry(blockSize: number): ResizeObserverEntry {
  const entry = { borderBoxSize: [{ blockSize, inlineSize: 800 }] }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: TanStack measureElement reads only entry.borderBoxSize[0].blockSize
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
  const scrollRef = useRef<HTMLDivElement | null>(null)
  useNativeChatRetiredMeasurements({
    itemKeys,
    scrollRef,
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
}): React.JSX.Element {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const handle = asVirtualizer(virtualizer)
  syncVirtualizerKeptRowSizesOnSwap(handle, transcriptKey, kept)
  useNativeChatKeptRowSizesEffects({
    kept,
    keepRows,
    transcriptKey,
    scrollRef,
    virtualizer: handle,
    virtualItems
  })
  return (
    <div
      ref={(node) => {
        if (node) {
          Object.defineProperty(node, 'clientWidth', { configurable: true, value: width })
        }
        scrollRef.current = node
      }}
    />
  )
}

describe('use-native-chat-kept-row-sizes invariants', () => {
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

  it('retires seeded keys once measured via ResizeObserver and does not persist unverified seeds on swap', () => {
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
    measureNativeChatRowElement(el0, makeResizeEntry(110), asVirtualizer(virtualizer))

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
      rows: [chatARows[0]]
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

  it('drops Mermaid diagram changes when the virtualizer swaps transcripts', () => {
    const chatARows = [makeItem(0, 'a0', 80)]
    const chatBRows = [makeItem(0, 'b0', 120)]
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
    measureNativeChatRowElement(rowEl, makeResizeEntry(320), handle)
    expect(mermaidDiagramCountChanged(handle, 'a0')).toBe(true)

    virtualizer.setVirtualItems(chatBRows)
    rerender(renderChat('chat-b', chatBRows))
    expect(mermaidDiagramCountChanged(handle, 'a0')).toBe(false)
  })

  it('prunes retired row keys from the Mermaid tracker on compaction while retaining active ones', () => {
    const rows = [makeItem(0, 'keep-0', 80), makeItem(1, 'retired-0', 80)]
    const virtualizer = createFakeVirtualizer(rows)
    const handle = asVirtualizer(virtualizer)

    for (const row of rows) {
      const el = document.createElement('div')
      el.setAttribute('data-index', String(row.index))
      measureNativeChatRowElement(el, makeResizeEntry(80), handle)
      el.innerHTML = '<div class="mermaid-block"><svg></svg></div>'
      bumpMermaidViewEpoch()
      measureNativeChatRowElement(el, makeResizeEntry(320), handle)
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

    expect(virtualizer.measure).toHaveBeenCalledTimes(1)
    expect(mermaidDiagramCountChanged(handle, 'retired-0')).toBe(false)
    expect(mermaidDiagramCountChanged(handle, 'keep-0')).toBe(true)
  })
})
