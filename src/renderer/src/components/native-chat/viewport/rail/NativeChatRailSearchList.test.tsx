// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatRailItem } from './native-chat-message-rail-items'
import { NativeChatRailSearchList } from './NativeChatRailSearchList'
import type { RailSearch } from './NativeChatRailSearch'

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)

function makeItems(count: number): NativeChatRailItem[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `msg-${i + 1}`,
    slotIndex: i,
    text: `Prompt number ${i + 1}`,
    hasImages: false,
    timestamp: null
  }))
}

function makeSearch(items: readonly NativeChatRailItem[], query = ''): RailSearch {
  return {
    panelId: 'rail-panel',
    query,
    keyboard: false,
    positions: new Map(items.map((item, i) => [item.id, i])),
    onQuery: vi.fn(),
    onMove: vi.fn(),
    onArrow: vi.fn(),
    onClose: vi.fn(),
    onFocusLeave: vi.fn()
  }
}

describe('NativeChatRailSearchList', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('renders all conversation prompts inside a natively scrollable sleek-scrollbar listbox', () => {
    const items = makeItems(45)
    const search = makeSearch(items)
    const onPick = vi.fn()
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView

    act(() => {
      root.render(
        <NativeChatRailSearchList
          items={items}
          index={20}
          matches={null}
          search={search}
          onPick={onPick}
        />
      )
    })

    const listbox = container.querySelector<HTMLDivElement>('[role="listbox"]')
    expect(listbox).not.toBeNull()
    expect(listbox?.className).toContain('overflow-y-auto')
    expect(listbox?.className).toContain('overscroll-contain')
    expect(listbox?.className).toContain('scrollbar-sleek')

    const options = container.querySelectorAll<HTMLButtonElement>('[role="option"]')
    expect(options).toHaveLength(45)
    expect(options[20]?.getAttribute('aria-selected')).toBe('true')
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center' })

    act(() => {
      options[44]?.click()
    })
    expect(onPick).toHaveBeenCalledWith(items[44])
  })

  it('scrolls newly selected rows into view when index changes and keeps input focus', () => {
    const items = makeItems(20)
    const search = makeSearch(items)
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView

    act(() => {
      root.render(
        <NativeChatRailSearchList
          items={items}
          index={2}
          matches={null}
          search={search}
          onPick={vi.fn()}
        />
      )
    })

    scrollIntoView.mockClear()

    act(() => {
      root.render(
        <NativeChatRailSearchList
          items={items}
          index={18}
          matches={null}
          search={search}
          onPick={vi.fn()}
        />
      )
    })

    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
    const option = container.querySelector<HTMLButtonElement>('#rail-panel-option-18')
    expect(option?.getAttribute('aria-selected')).toBe('true')
    const mouseDownEvent = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    act(() => {
      option?.dispatchEvent(mouseDownEvent)
    })
    expect(mouseDownEvent.defaultPrevented).toBe(true)
  })
})
