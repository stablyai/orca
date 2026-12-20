// @vitest-environment happy-dom
import React, { useCallback, useRef, useState } from 'react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import { ActivityInboxList, useActivityInboxGroups } from './ActivityInboxList'
import { activityInboxGroupKey } from './activity-inbox-grouping'
import type { ActivityInboxEntry } from './activity-inbox-entries'

vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string) => fallback
}))

vi.mock('@/components/bots/BotAvatar', () => ({
  BotAvatar: () => null
}))

vi.mock('./activity-inbox-entries', () => ({
  ActivityInboxEntryRow: ({ entry }: { entry: ActivityInboxEntry }) => (
    <div data-entry-key={entry.key} />
  )
}))

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = []
  readonly observed = new Set<Element>()
  constructor(private readonly callback: ResizeObserverCallback) {
    FakeResizeObserver.instances.push(this)
  }
  observe(target: Element): void {
    this.observed.add(target)
  }
  unobserve(target: Element): void {
    this.observed.delete(target)
  }
  disconnect(): void {
    this.observed.clear()
  }
  trigger(target: Element): void {
    const entry = {
      target,
      contentRect: { width: 800, height: 600 }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: callbacks under test ignore entry details beyond target.
    this.callback([entry] as unknown as ResizeObserverEntry[], this as unknown as ResizeObserver)
  }
}

function triggerScrollerResize(scroller: Element): void {
  act(() => {
    for (const observer of FakeResizeObserver.instances) {
      if (observer.observed.has(scroller)) {
        observer.trigger(scroller)
      }
    }
  })
}

function makeBot(id: string, name: string): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial fixture holding only the fields the header reads.
  return { id, hostId: 'local', name } as Bot
}

function makeEntry(key: string, bot: Bot): ActivityInboxEntry {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked entry row renders only the key.
  return { kind: 'agent', key, at: 1_000, read: true, bot, thread: {} } as ActivityInboxEntry
}

const BOT_A = makeBot('bot-a', 'Bot A')
const BOT_B = makeBot('bot-b', 'Bot B')
const ENTRIES: ActivityInboxEntry[] = [
  ...Array.from({ length: 5 }, (_, index) => makeEntry(`agent:a${index}`, BOT_A)),
  ...Array.from({ length: 44 }, (_, index) => makeEntry(`agent:b${index}`, BOT_B))
]

function Harness(): React.JSX.Element {
  const { listRows, collapsedGroups, onToggleGroup } = useActivityInboxGroups(ENTRIES, true)
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const attachScrollElement = useCallback((element: HTMLDivElement | null) => {
    setScrollElement(element)
  }, [])
  return (
    <div ref={attachScrollElement} data-testid="scroller" style={{ overflowY: 'auto' }}>
      <button type="button" data-testid="other-control">
        Other
      </button>
      <div data-testid="stopped-target" onPointerDown={(event) => event.stopPropagation()}>
        Stopped
      </div>
      <ActivityInboxList
        listRows={listRows}
        collapsedGroups={collapsedGroups}
        onToggleGroup={onToggleGroup}
        selectedKey={null}
        popoverItemKey={null}
        picking={false}
        scrollElement={scrollElement}
        listRef={listRef}
        listLabel="Activity"
        onKeyDown={() => {}}
        onFocus={() => {}}
        onPopoverOpenChange={() => {}}
        onClosePopover={() => {}}
        onOpened={() => {}}
        onOpenThread={() => {}}
      />
    </div>
  )
}

function headerButton(container: HTMLElement, bot: Bot): HTMLButtonElement | null {
  const groupKey = activityInboxGroupKey(bot)
  for (const candidate of container.querySelectorAll<HTMLButtonElement>('[data-group-key]')) {
    if (candidate.getAttribute('data-group-key') === groupKey) {
      return candidate
    }
  }
  return null
}

describe('ActivityInboxList group header focus', () => {
  let originalOffsetHeight: PropertyDescriptor | undefined
  let originalOwnerResizeObserver: typeof ResizeObserver | undefined

  beforeEach(() => {
    FakeResizeObserver.instances = []
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const ownerWindow = document.defaultView
    if (ownerWindow) {
      originalOwnerResizeObserver = ownerWindow.ResizeObserver
      ownerWindow.ResizeObserver = FakeResizeObserver
    }
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    const ownerWindow = document.defaultView
    if (ownerWindow && originalOwnerResizeObserver) {
      ownerWindow.ResizeObserver = originalOwnerResizeObserver
    }
    if (originalOffsetHeight) {
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight)
    } else {
      Reflect.deleteProperty(HTMLElement.prototype, 'offsetHeight')
    }
    originalOffsetHeight = undefined
    originalOwnerResizeObserver = undefined
  })

  it('returns focus to a toggled header that mounts after crossing the virtualization threshold', () => {
    originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get: () => 96
    })
    const view = render(<Harness />)
    const scroller = view.getByTestId('scroller')
    let scrollerHeight = 600
    Object.defineProperty(scroller, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 800,
        bottom: scrollerHeight,
        width: 800,
        height: scrollerHeight,
        toJSON: () => ({})
      })
    })
    Object.defineProperty(scroller, 'clientHeight', {
      configurable: true,
      get: () => scrollerHeight
    })
    Object.defineProperty(scroller, 'clientWidth', {
      configurable: true,
      get: () => 800
    })
    triggerScrollerResize(scroller)

    // Collapse Bot A: 51 rows drop below the 50-row threshold into natural flow.
    const collapsed = headerButton(view.container, BOT_A)
    if (!collapsed) {
      throw new Error('Bot A header is not mounted')
    }
    collapsed.focus()
    fireEvent.click(collapsed)
    const natural = headerButton(view.container, BOT_A)
    if (!natural) {
      throw new Error('Bot A header is not mounted in natural flow')
    }
    expect(natural.getAttribute('aria-expanded')).toBe('false')

    // Expand again while the scroller reports no height yet: the virtualized
    // first window is empty, so the header only mounts on a later
    // virtualizer-only resize notification.
    scrollerHeight = 0
    natural.focus()
    fireEvent.click(natural)
    expect(headerButton(view.container, BOT_A)).toBeNull()
    expect(document.activeElement).toBe(document.body)

    scrollerHeight = 600
    triggerScrollerResize(scroller)

    const late = headerButton(view.container, BOT_A)
    if (!late) {
      throw new Error('Bot A header did not mount after the resize')
    }
    expect(document.activeElement).toBe(late)
  })

  // Drives Bot A to the pending state: expanded across the threshold while the scroller reports no
  // height, so no header is mounted and focus sits on the body awaiting the late mount.
  function renderPendingExpansion() {
    originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get: () => 96
    })
    const view = render(<Harness />)
    const scroller = view.getByTestId('scroller')
    let scrollerHeight = 600
    Object.defineProperty(scroller, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 800,
        bottom: scrollerHeight,
        width: 800,
        height: scrollerHeight,
        toJSON: () => ({})
      })
    })
    Object.defineProperty(scroller, 'clientHeight', {
      configurable: true,
      get: () => scrollerHeight
    })
    Object.defineProperty(scroller, 'clientWidth', {
      configurable: true,
      get: () => 800
    })
    triggerScrollerResize(scroller)
    const collapsed = headerButton(view.container, BOT_A)
    if (!collapsed) {
      throw new Error('Bot A header is not mounted')
    }
    collapsed.focus()
    fireEvent.click(collapsed)
    const natural = headerButton(view.container, BOT_A)
    if (!natural) {
      throw new Error('Bot A header is not mounted in natural flow')
    }
    scrollerHeight = 0
    natural.focus()
    fireEvent.click(natural)
    expect(headerButton(view.container, BOT_A)).toBeNull()
    expect(document.activeElement).toBe(document.body)
    return {
      view,
      scroller,
      setScrollerHeight: (height: number) => {
        scrollerHeight = height
      }
    }
  }

  it('does not steal focus when the user moved on before the delayed mount', () => {
    const { view, scroller, setScrollerHeight } = renderPendingExpansion()
    const other = view.getByTestId('other-control')
    other.focus()
    fireEvent.pointerDown(scroller)
    other.blur()
    expect(document.activeElement).toBe(document.body)

    setScrollerHeight(600)
    triggerScrollerResize(scroller)

    const late = headerButton(view.container, BOT_A)
    if (!late) {
      throw new Error('Bot A header did not mount after the resize')
    }
    expect(document.activeElement).toBe(document.body)
  })

  it('does not steal focus back after focus landed and dropped to the body', () => {
    const { view, scroller, setScrollerHeight } = renderPendingExpansion()
    setScrollerHeight(600)
    triggerScrollerResize(scroller)
    const late = headerButton(view.container, BOT_A)
    if (!late) {
      throw new Error('Bot A header did not mount after the resize')
    }
    expect(document.activeElement).toBe(late)

    late.blur()
    expect(document.activeElement).toBe(document.body)
    view.rerender(<Harness />)
    expect(document.activeElement).toBe(document.body)
  })

  it('does not steal focus when the moved-on pointerdown is stopped by a descendant', () => {
    const { view, scroller, setScrollerHeight } = renderPendingExpansion()
    fireEvent.pointerDown(view.getByTestId('stopped-target'))
    expect(document.activeElement).toBe(document.body)

    setScrollerHeight(600)
    triggerScrollerResize(scroller)

    const late = headerButton(view.container, BOT_A)
    if (!late) {
      throw new Error('Bot A header did not mount after the resize')
    }
    expect(document.activeElement).toBe(document.body)
  })

  it('does not steal focus when focus leaves the document before the delayed mount', () => {
    const { view, scroller, setScrollerHeight } = renderPendingExpansion()
    // Tabbing past the last control leaves the document (window blur in Chromium/Electron) and fires
    // no focusin; happy-dom cannot traverse to browser chrome, so blur stands in for that exit.
    act(() => {
      window.dispatchEvent(new Event('blur'))
    })

    setScrollerHeight(600)
    triggerScrollerResize(scroller)

    const late = headerButton(view.container, BOT_A)
    if (!late) {
      throw new Error('Bot A header did not mount after the resize')
    }
    expect(document.activeElement).toBe(document.body)
  })
})
