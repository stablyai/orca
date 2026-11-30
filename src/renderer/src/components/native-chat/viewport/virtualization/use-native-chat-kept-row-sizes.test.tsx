// @vitest-environment happy-dom

import { Activity, useRef } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import type { VirtualItem, Virtualizer } from '@tanstack/react-virtual'
import {
  measureNativeChatRowElement,
  syncVirtualizerKeptRowSizesOnSwap,
  useNativeChatKeptRowSizesEffects,
  type KeptRowSizes
} from './use-native-chat-kept-row-sizes'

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
  const virtualizer: FakeVirtualizer = {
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
    })
  }
  return Object.assign(virtualizer, {
    setVirtualItems(next: VirtualItem[]) {
      currentItems = next
    }
  })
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
  syncVirtualizerKeptRowSizesOnSwap(
    virtualizer as unknown as Virtualizer<HTMLDivElement, Element>,
    transcriptKey,
    kept
  )
  useNativeChatKeptRowSizesEffects({
    kept,
    keepRows,
    transcriptKey,
    scrollRef,
    virtualizer: virtualizer as unknown as Virtualizer<HTMLDivElement, Element>,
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

    // Measure both seeded rows via ResizeObserver before scrolling away and hiding.
    for (const row of initialRows) {
      const el = document.createElement('div')
      el.setAttribute('data-index', String(row.index))
      measureNativeChatRowElement(
        el,
        {
          borderBoxSize: [{ blockSize: row.size, inlineSize: 800 }]
        } as unknown as ResizeObserverEntry,
        virtualizer as unknown as Virtualizer<HTMLDivElement, Element>
      )
    }

    // User scrolled to a later range before hiding the Activity boundary.
    const scrolledRows = [makeItem(2, 'r2', 160), makeItem(3, 'r3', 180)]
    virtualizer.itemSizeCache.set('r2', 160)
    virtualizer.itemSizeCache.set('r3', 180)
    ;(
      virtualizer as FakeVirtualizer & { setVirtualItems: (items: VirtualItem[]) => void }
    ).setVirtualItems(scrolledRows)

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

    // Revealing the same transcriptKey must not re-run the initial kept-row check or wipe sizes.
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

    // r0 leaves the visible range before ResizeObserver ever delivers an entry for it.
    const shiftedRows = [makeItem(1, 'r1', 140), makeItem(2, 'r2', 100)]
    ;(
      virtualizer as FakeVirtualizer & { setVirtualItems: (items: VirtualItem[]) => void }
    ).setVirtualItems(shiftedRows)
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

    // Only a0 receives a real ResizeObserver measurement; a1 remains an unverified seed.
    const el0 = document.createElement('div')
    el0.setAttribute('data-index', '0')
    measureNativeChatRowElement(
      el0,
      { borderBoxSize: [{ blockSize: 110, inlineSize: 800 }] } as unknown as ResizeObserverEntry,
      virtualizer as unknown as Virtualizer<HTMLDivElement, Element>
    )

    // Swap to chat-b: only verified row a0 should be persisted for chat-a.
    ;(
      virtualizer as FakeVirtualizer & { setVirtualItems: (items: VirtualItem[]) => void }
    ).setVirtualItems(chatBRows)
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
})
