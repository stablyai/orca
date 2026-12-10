// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  isLeftwardSwipe,
  SIDEBAR_SWIPE_EVENT,
  type SidebarSwipeDetail
} from '../../terminal/document/surface-input/sidebar-swipe-handoff'
import type { SidebarPageDrag } from './sidebar-page-drag'
import { useSidebarContentSwipe } from './use-sidebar-content-swipe.web'

function touchEvent(
  type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel',
  options: {
    target: Element
    touches: { identifier: number; clientX: number; clientY: number }[]
    timeStamp: number
    cancelable?: boolean
  }
): Event {
  const event = new Event(type, {
    bubbles: true,
    cancelable: options.cancelable ?? type === 'touchmove'
  })
  Object.defineProperty(event, 'touches', { value: options.touches })
  Object.defineProperty(event, 'timeStamp', { value: options.timeStamp })
  return event
}

let renderer: ReactTestRenderer | null = null
let container: HTMLDivElement | null = null

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  container?.remove()
  container = null
})

function mountSwipe(drag: SidebarPageDrag, enabled = true) {
  let attachRef: ((node: unknown) => void) | null = null
  const refs: ((node: unknown) => void)[] = []
  function Harness(props: { drag: SidebarPageDrag; enabled: boolean }) {
    const ref = useSidebarContentSwipe(props.drag, props.enabled)
    attachRef = ref
    refs.push(ref)
    return createElement('div')
  }
  container = document.createElement('div')
  document.body.appendChild(container)
  act(() => {
    renderer = create(createElement(Harness, { drag, enabled }))
  })
  act(() => {
    attachRef?.(container)
  })
  return {
    root: container,
    refs,
    rerender: (nextDrag: SidebarPageDrag, nextEnabled = true) =>
      act(() => {
        renderer?.update(createElement(Harness, { drag: nextDrag, enabled: nextEnabled }))
      })
  }
}

describe('isLeftwardSwipe', () => {
  it('stays undecided for slightly arced leftward motion below vertical slop, then claims when straightened', () => {
    expect(isLeftwardSwipe(-10, 7)).toBeNull()
    expect(isLeftwardSwipe(-15, 8)).toBe(true)
    expect(isLeftwardSwipe(-10, 10)).toBe(false)
    expect(isLeftwardSwipe(10, 0)).toBe(false)
    expect(isLeftwardSwipe(0, 10)).toBe(false)
  })
})

describe('useSidebarContentSwipe (web)', () => {
  it('anchors drag deltas to the claim offset with zero first-claim jump and tracks 1:1', () => {
    const begin = vi.fn<() => void>()
    const follow = vi.fn<(translationX: number) => void>()
    const end = vi.fn<(velocityX: number, success: boolean) => void>()
    const drag: SidebarPageDrag = { begin, follow, end }
    const { root } = mountSwipe(drag)
    const prose = document.createElement('p')
    root.appendChild(prose)

    prose.dispatchEvent(
      touchEvent('touchstart', {
        target: prose,
        touches: [{ identifier: 1, clientX: 300, clientY: 200 }],
        timeStamp: 100
      })
    )
    // Slightly diagonal crossing slop stays undecided.
    const diagMove = touchEvent('touchmove', {
      target: prose,
      touches: [{ identifier: 1, clientX: 290, clientY: 207 }],
      timeStamp: 116
    })
    prose.dispatchEvent(diagMove)
    expect(drag.begin).not.toHaveBeenCalled()
    expect(diagMove.defaultPrevented).toBe(false)

    // Straightens leftward: claims at x=280 with follow(0), not follow(-20).
    const claimMove = touchEvent('touchmove', {
      target: prose,
      touches: [{ identifier: 1, clientX: 280, clientY: 208 }],
      timeStamp: 132
    })
    prose.dispatchEvent(claimMove)
    expect(drag.begin).toHaveBeenCalledTimes(1)
    expect(drag.follow).toHaveBeenLastCalledWith(0)
    expect(claimMove.defaultPrevented).toBe(true)

    // Subsequent moves track 1:1 from claimX=280.
    prose.dispatchEvent(
      touchEvent('touchmove', {
        target: prose,
        touches: [{ identifier: 1, clientX: 265, clientY: 208 }],
        timeStamp: 148
      })
    )
    prose.dispatchEvent(
      touchEvent('touchmove', {
        target: prose,
        touches: [{ identifier: 1, clientX: 240, clientY: 209 }],
        timeStamp: 164
      })
    )
    expect(drag.follow).toHaveBeenNthCalledWith(1, 0)
    expect(drag.follow).toHaveBeenNthCalledWith(2, -15)
    expect(drag.follow).toHaveBeenNthCalledWith(3, -40)

    prose.dispatchEvent(
      touchEvent('touchend', {
        target: prose,
        touches: [],
        timeStamp: 172
      })
    )
    expect(end).toHaveBeenCalledTimes(1)
    const [velocity, success] = end.mock.calls[0]
    expect(success).toBe(true)
    expect(velocity).toBeLessThan(-500)
  })

  it('performs zero layout reads on touchstart, vertical scroll, and post-claim touchmoves', () => {
    const drag: SidebarPageDrag = { begin: vi.fn(), follow: vi.fn(), end: vi.fn() }
    const { root } = mountSwipe(drag)
    const row = document.createElement('div')
    const prose = document.createElement('span')
    row.appendChild(prose)
    root.appendChild(row)

    let layoutReads = 0
    for (const el of [row, prose]) {
      Object.defineProperty(el, 'scrollWidth', {
        get: () => {
          layoutReads += 1
          return 300
        }
      })
      Object.defineProperty(el, 'clientWidth', {
        get: () => {
          layoutReads += 1
          return 300
        }
      })
    }

    // Vertical scroll: zero layout reads on touchstart or touchmove.
    prose.dispatchEvent(
      touchEvent('touchstart', {
        target: prose,
        touches: [{ identifier: 1, clientX: 200, clientY: 200 }],
        timeStamp: 10
      })
    )
    expect(layoutReads).toBe(0)
    prose.dispatchEvent(
      touchEvent('touchmove', {
        target: prose,
        touches: [{ identifier: 1, clientX: 198, clientY: 185 }],
        timeStamp: 26
      })
    )
    expect(layoutReads).toBe(0)
    prose.dispatchEvent(touchEvent('touchend', { target: prose, touches: [], timeStamp: 40 }))

    // Leftward swipe: zero reads on touchstart, single check on claim, zero reads on subsequent moves.
    prose.dispatchEvent(
      touchEvent('touchstart', {
        target: prose,
        touches: [{ identifier: 2, clientX: 300, clientY: 200 }],
        timeStamp: 100
      })
    )
    expect(layoutReads).toBe(0)

    prose.dispatchEvent(
      touchEvent('touchmove', {
        target: prose,
        touches: [{ identifier: 2, clientX: 280, clientY: 200 }],
        timeStamp: 116
      })
    )
    const readsAtClaim = layoutReads
    expect(readsAtClaim).toBeGreaterThan(0)

    for (let i = 1; i <= 10; i += 1) {
      prose.dispatchEvent(
        touchEvent('touchmove', {
          target: prose,
          touches: [{ identifier: 2, clientX: 280 - i * 12, clientY: 200 }],
          timeStamp: 116 + i * 16
        })
      )
    }
    expect(layoutReads).toBe(readsAtClaim)
  })

  it('yields to horizontally scrollable code blocks without preventing default', () => {
    const drag: SidebarPageDrag = { begin: vi.fn(), follow: vi.fn(), end: vi.fn() }
    const { root } = mountSwipe(drag)
    const codeBlock = document.createElement('pre')
    codeBlock.style.overflowX = 'auto'
    Object.defineProperty(codeBlock, 'scrollWidth', { value: 900 })
    Object.defineProperty(codeBlock, 'clientWidth', { value: 320 })
    const token = document.createElement('code')
    codeBlock.appendChild(token)
    root.appendChild(codeBlock)

    token.dispatchEvent(
      touchEvent('touchstart', {
        target: token,
        touches: [{ identifier: 1, clientX: 300, clientY: 200 }],
        timeStamp: 100
      })
    )
    const move = touchEvent('touchmove', {
      target: token,
      touches: [{ identifier: 1, clientX: 260, clientY: 200 }],
      timeStamp: 116
    })
    token.dispatchEvent(move)

    expect(drag.begin).not.toHaveBeenCalled()
    expect(move.defaultPrevented).toBe(false)
  })

  it('zeros release velocity after pausing before touchend and anchors terminal handoffs', () => {
    const drag: SidebarPageDrag = { begin: vi.fn(), follow: vi.fn(), end: vi.fn() }
    const { root, refs, rerender } = mountSwipe(drag)

    // Stable ref identity across re-renders.
    rerender(drag, true)
    expect(refs[0]).toBe(refs[1])

    const prose = document.createElement('p')
    root.appendChild(prose)
    prose.dispatchEvent(
      touchEvent('touchstart', {
        target: prose,
        touches: [{ identifier: 1, clientX: 300, clientY: 200 }],
        timeStamp: 100
      })
    )
    prose.dispatchEvent(
      touchEvent('touchmove', {
        target: prose,
        touches: [{ identifier: 1, clientX: 280, clientY: 200 }],
        timeStamp: 116
      })
    )
    prose.dispatchEvent(
      touchEvent('touchmove', {
        target: prose,
        touches: [{ identifier: 1, clientX: 220, clientY: 200 }],
        timeStamp: 132
      })
    )
    // Pause > 100ms before releasing.
    prose.dispatchEvent(
      touchEvent('touchend', {
        target: prose,
        touches: [],
        timeStamp: 350
      })
    )
    expect(drag.end).toHaveBeenLastCalledWith(0, true)

    // Terminal handoff anchors to the first handed-off move without slop jump.
    const emit = (detail: SidebarSwipeDetail) =>
      root.dispatchEvent(new CustomEvent(SIDEBAR_SWIPE_EVENT, { bubbles: true, detail }))
    emit({ phase: 'start', x: 300, y: 150, at: 500 })
    emit({ phase: 'move', x: 282, y: 150, at: 516 })
    emit({ phase: 'move', x: 252, y: 150, at: 532 })
    emit({ phase: 'end' })
    expect(drag.follow).toHaveBeenNthCalledWith(3, 0)
    expect(drag.follow).toHaveBeenNthCalledWith(4, -30)
  })
})
