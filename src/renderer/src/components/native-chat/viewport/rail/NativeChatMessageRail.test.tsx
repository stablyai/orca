// @vitest-environment happy-dom

import { useMemo, useRef } from 'react'
import { act } from '@testing-library/react'
import { createRoot } from 'react-dom/client'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { NativeChatContextClearFade } from '../../conversation/projection/NativeChatContextClearFade'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import type {
  NativeChatRailItem,
  NativeChatRailOutlineEntry
} from './native-chat-message-rail-items'
import { NativeChatMessageRail } from './NativeChatMessageRail'
import { useNativeChatMessageRail } from './use-native-chat-message-rail'

// Rail and hook together in a tall pane, as NativeChatMessageList renders them: the tick cap, the
// list's inventory and its focus contract with the composer.

type Props = {
  loaded: number
  outline?: number
  listEnabled?: boolean
  clearing?: boolean
  onSelect: (item: NativeChatRailItem) => void
}

function slotsOf(loaded: number, from: number): NativeChatTranscriptSlot[] {
  return Array.from(
    { length: loaded },
    (_, index) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rail reads only these slot and message fields.
      ({
        kind: 'message',
        turnKey: `m${from + index}`,
        message: {
          id: `m${from + index}`,
          role: 'user',
          source: 'transcript',
          timestamp: Date.UTC(2026, 10, 20, 9, index),
          blocks: [{ type: 'text', text: `prompt ${from + index + 1}` }]
        }
      }) as unknown as NativeChatTranscriptSlot
  )
}

function Rail({ loaded, outline = 0, listEnabled = true, onSelect }: Props): React.JSX.Element {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const slots = useMemo(() => slotsOf(loaded, outline), [loaded, outline])
  const entries = useMemo<NativeChatRailOutlineEntry[]>(
    () =>
      Array.from({ length: outline }, (_, index) => ({
        id: `m${index}`,
        slotIndex: null,
        text: `older ${index + 1}`,
        hasImages: false,
        timestamp: null
      })),
    [outline]
  )
  const turnRows = useMemo(() => ({ messages: [], turnKeys: [] }), [])
  const rail = useNativeChatMessageRail({
    scrollRef,
    slots,
    turnRows,
    virtualItems: [],
    outline: entries
  })
  return (
    <div className="relative">
      <div ref={scrollRef} data-native-chat-scroll />
      <NativeChatMessageRail rail={rail} onSelect={onSelect} listEnabled={listEnabled} />
      <button type="button">Jump to latest</button>
    </div>
  )
}

function Harness(props: Props): React.JSX.Element {
  return (
    <TooltipProvider>
      <textarea aria-label="composer" defaultValue="hello world" />
      <NativeChatContextClearFade clearing={props.clearing ?? false}>
        <Rail {...props} />
      </NativeChatContextClearFade>
    </TooltipProvider>
  )
}

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
const onSelect = vi.fn<(item: NativeChatRailItem) => void>()

beforeEach(() => {
  vi.useFakeTimers()
  // Testing Library drains its own setTimeout(0) after user-event only under jest-named fake timers.
  vi.stubGlobal('jest', { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) })
  // A 800×900 pane; every box lays out at 300×400 so the list has a window to render.
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(900)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(400)
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(300)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 400))
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  onSelect.mockReset()
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function render(props: Omit<Props, 'onSelect'>): void {
  act(() => root.render(<Harness {...props} onSelect={onSelect} />))
}

const ticks = (): HTMLButtonElement[] =>
  Array.from(container.querySelectorAll<HTMLButtonElement>('[data-native-chat-rail-tick]'))
const panel = (): HTMLElement | null => container.querySelector('[data-native-chat-rail-panel]')
const filter = (): HTMLInputElement | null =>
  container.querySelector('[data-native-chat-rail-panel] input')
const tabStop = (): HTMLButtonElement => ticks().find((tick) => tick.tabIndex === 0)!

function user() {
  return userEvent.setup({ delay: null })
}

describe('rail keys', () => {
  it('walks into unsampled outline ticks; Space jumps one; Alt+↓ lists every message', async () => {
    const keys = user()
    render({ loaded: 30, outline: 150 })
    act(() => tabStop().focus())
    await keys.keyboard('{Home}{ArrowDown}{ArrowDown}{ArrowDown}')
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Message 4 of 180: older 4')
    await keys.keyboard(' ')
    expect(onSelect).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'm3', slotIndex: null })
    )
    await keys.keyboard('{Alt>}{ArrowDown}{/Alt}')
    expect(document.activeElement).toBe(filter())
    expect(panel()?.getAttribute('role')).toBe('dialog')
    await keys.keyboard('p')
    expect(panel()?.textContent).toContain('30 of 180')
    // Esc clears the query, then returns to the outline tick that opened the list.
    await keys.keyboard('{Escape}{Escape}')
    expect(panel()).toBeNull()
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Message 4 of 180: older 4')
  })

  it('Esc clears a query before closing; Tab and Shift+Tab leave and close', async () => {
    const keys = user()
    render({ loaded: 30 })
    const opener = tabStop()
    act(() => opener.focus())
    await keys.keyboard('{Alt>}{ArrowDown}{/Alt}')
    await keys.keyboard('prompt 1')
    await keys.keyboard('{Escape}')
    expect(filter()?.value).toBe('')
    expect(panel()).not.toBeNull()
    await keys.keyboard('{Shift>}{Tab}{/Shift}')
    expect(panel()).toBeNull()
    expect(document.activeElement).toBe(opener)
    await keys.keyboard('{Alt>}{ArrowDown}{/Alt}')
    await keys.keyboard('{Tab}')
    expect(panel()).toBeNull()
    expect(document.activeElement?.textContent).toBe('Jump to latest')
  })

  it('shows no count until the reader types, then "n of N" over the listed rows', async () => {
    const keys = user()
    render({ loaded: 180 })
    act(() => tabStop().focus())
    await keys.keyboard('{Alt>}{ArrowDown}{/Alt}')
    expect(panel()?.textContent).not.toMatch(/\d+ of \d+/)
    await keys.keyboard('prompt 1')
    // prompt 1, 10–19, 100–180
    expect(panel()?.textContent).toContain('92 of 180')
  })

  it('Enter picks the highlighted loaded row and returns focus to the opener', async () => {
    const keys = user()
    render({ loaded: 30 })
    const opener = tabStop()
    act(() => opener.focus())
    await keys.keyboard('{Alt>}{ArrowDown}{/Alt}')
    await keys.keyboard('prompt 12{Enter}')
    expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'm11', slotIndex: 11 }))
    expect(panel()).toBeNull()
    expect(document.activeElement).toBe(opener)
  })
})

describe('pane resize and hidden retention', () => {
  it('preserves visibility and tick capacity on 0x0 hidden measurement while reacting to real narrow resizes', () => {
    let width = 800
    let height = 900
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => height)

    const observers: FakeResizeObserver[] = []
    class FakeResizeObserver implements ResizeObserver {
      readonly callback: ResizeObserverCallback
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback
        observers.push(this)
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)

    const notifyResize = (): void => {
      act(() => {
        for (const observer of observers) {
          observer.callback([], observer)
        }
      })
    }

    render({ loaded: 20 })
    expect(ticks()).toHaveLength(20)

    // Retained hidden pane reports 0x0; rail state must not be poisoned.
    width = 0
    height = 0
    notifyResize()
    expect(container.querySelector('[data-native-chat-rail]')).not.toBeNull()
    expect(ticks()).toHaveLength(20)

    // Real narrow resize hides the rail.
    width = 400
    height = 900
    notifyResize()
    expect(container.querySelector('[data-native-chat-rail]')).toBeNull()
    expect(ticks()).toHaveLength(0)

    // Resizing back above the width threshold restores visibility and tick capacity.
    width = 800
    height = 900
    notifyResize()
    expect(container.querySelector('[data-native-chat-rail]')).not.toBeNull()
    expect(ticks()).toHaveLength(20)
  })
})

describe('rail width threshold', () => {
  it('matches the 512px container query at a fractional 511.5px content width', () => {
    // A 541.5px scroller with 15px classic gutters: clientWidth rounds its 511.5px content up to 512.
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(512)
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(542)
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 541.5, 400)
    )
    const observers: ResizeObserverCallback[] = []
    vi.stubGlobal(
      'ResizeObserver',
      class implements ResizeObserver {
        constructor(callback: ResizeObserverCallback) {
          observers.push(callback)
        }
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      }
    )
    const resize = (width: number): void => {
      act(() => {
        for (const callback of observers) {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rail reads only contentRect.
          callback([{ contentRect: new DOMRect(0, 0, width, 900) } as ResizeObserverEntry], {
            disconnect() {}
          } as ResizeObserver)
        }
      })
    }

    render({ loaded: 20 })
    expect(container.querySelector('[data-native-chat-rail]')).toBeNull()
    resize(512)
    expect(ticks()).toHaveLength(20)
    resize(511.5)
    expect(container.querySelector('[data-native-chat-rail]')).toBeNull()
  })
})

describe('rail wheel', () => {
  // Browsing the rail must not scroll the transcript behind the popup: React's root wheel listener
  // is passive, so the rail holds a non-passive veto on its own overlay container.
  function trackPrevented(target: Element, init: WheelEventInit = { deltaY: 240 }): boolean {
    let defaultPreventedTarget = false
    const listener = (event: Event): void => {
      if (event.defaultPrevented) {
        defaultPreventedTarget = true
      }
    }
    document.addEventListener('wheel', listener)
    act(() => {
      target.dispatchEvent(new WheelEvent('wheel', { ...init, bubbles: true, cancelable: true }))
    })
    document.removeEventListener('wheel', listener)
    return defaultPreventedTarget
  }

  it('vetoes transcript scroll while browsing the expanded rail, but not when closed or zooming', async () => {
    const keys = user()
    render({ loaded: 30 })
    const opener = tabStop()
    const railContainer = (): HTMLElement =>
      container.querySelector<HTMLElement>('[data-native-chat-rail]')!.parentElement!

    // Closed rail: the veto hears the wheel on its container but hands it to the transcript.
    expect(trackPrevented(railContainer())).toBe(false)

    // Focusing a tick previews it: the expanded rail owns plain wheel input, while zoom stays a
    // browser concern.
    act(() => opener.focus())
    expect(trackPrevented(opener)).toBe(true)
    // The vetoed wheel still steps the rail highlight.
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Message 6 of 30: prompt 6')
    // Zoom stays a browser concern even while the rail owns plain wheel input.
    expect(trackPrevented(opener, { ctrlKey: true, deltaY: 240 })).toBe(false)

    // Leaving the rail hands scroll back to the transcript without moving the highlight: closing
    // the preview (Escape, like pointer leave) returns wheel input to the transcript.
    await keys.keyboard('{Escape}')
    expect(trackPrevented(railContainer())).toBe(false)
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Message 6 of 30: prompt 6')
  })

  it('attaches the wheel veto when the overlay mounts after messages arrive or a resize swap', () => {
    const observers: ResizeObserverCallback[] = []
    vi.stubGlobal(
      'ResizeObserver',
      class implements ResizeObserver {
        constructor(callback: ResizeObserverCallback) {
          observers.push(callback)
        }
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      }
    )
    const resize = (width: number): void => {
      act(() => {
        for (const callback of observers) {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rail reads only contentRect.
          callback([{ contentRect: new DOMRect(0, 0, width, 900) } as ResizeObserverEntry], {
            disconnect() {}
          } as ResizeObserver)
        }
      })
    }
    const railContainer = (): HTMLElement | null =>
      container.querySelector<HTMLElement>('[data-native-chat-rail]')?.parentElement ?? null
    const vetoed = (): boolean => {
      const overlay = railContainer()
      return overlay !== null && trackPrevented(overlay)
    }

    // A chat with no messages yet: the rail renders nothing, so there is no container to hold a veto.
    render({ loaded: 0 })
    resize(800)
    expect(railContainer()).toBeNull()
    expect(vetoed()).toBe(false)

    // Messages arrive after mount: the overlay appears without remounting the component, and the
    // veto must be listening on the container it just gained once a tick owns wheel input.
    render({ loaded: 30 })
    resize(800)
    expect(railContainer()).not.toBeNull()
    act(() => tabStop().focus())
    expect(vetoed()).toBe(true)

    // A resize that hides the rail replaces the overlay; the veto must survive the swap.
    resize(400)
    expect(railContainer()).toBeNull()
    resize(800)
    expect(railContainer()).not.toBeNull()
    act(() => tabStop().focus())
    expect(vetoed()).toBe(true)
  })
})
