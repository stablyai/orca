// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import {
  beginMiddleClickAutoscroll,
  cancelMiddleClickAutoscroll,
  installMiddleClickAutoscroll
} from './middle-click-autoscroll'
import { getMiddleClickAutoscrollScrollPosition } from './middle-click-autoscroll-model'
import { installMouseHistoryButtons } from './mouse-history-buttons'

const base = {
  anchorX: 100,
  anchorY: 100,
  pointerX: 100,
  pointerY: 100,
  scrollLeft: 0,
  scrollTop: 0,
  maxScrollLeft: 400,
  maxScrollTop: 800,
  elapsedMs: 32
}

describe('middle-click autoscroll velocity', () => {
  it('does not scroll inside the dead zone and scrolls just past it', () => {
    expect(getMiddleClickAutoscrollScrollPosition({ ...base, pointerY: 108 })).toBeNull()
    expect(getMiddleClickAutoscrollScrollPosition({ ...base, pointerX: 92 })).toBeNull()
    expect(
      getMiddleClickAutoscrollScrollPosition({ ...base, pointerY: 109, elapsedMs: 16 })
    ).toEqual({ scrollLeft: 0, scrollTop: 10 * 0.016 })
  })

  it('scales speed with distance past the dead zone', () => {
    expect(getMiddleClickAutoscrollScrollPosition({ ...base, pointerY: 158 })).toEqual({
      scrollLeft: 0,
      scrollTop: (58 - 8) * 10 * 0.032
    })
    expect(getMiddleClickAutoscrollScrollPosition({ ...base, pointerY: 208 })).toEqual({
      scrollLeft: 0,
      scrollTop: (108 - 8) * 10 * 0.032
    })
  })

  it('caps both frame time and speed', () => {
    expect(
      getMiddleClickAutoscrollScrollPosition({ ...base, pointerY: 208, elapsedMs: 1000 })
    ).toEqual(getMiddleClickAutoscrollScrollPosition({ ...base, pointerY: 208, elapsedMs: 32 }))
    // 10000px past the anchor would be 99920px/s uncapped; the cap holds it to 3200px/s.
    expect(getMiddleClickAutoscrollScrollPosition({ ...base, pointerY: 10100 })).toEqual({
      scrollLeft: 0,
      scrollTop: 3200 * 0.032
    })
  })

  it('moves both axes independently and clamps at the scroll edges', () => {
    expect(
      getMiddleClickAutoscrollScrollPosition({
        ...base,
        scrollLeft: 100,
        scrollTop: 790,
        pointerX: 0,
        pointerY: 500
      })
    ).toEqual({ scrollLeft: 100 - 92 * 10 * 0.032, scrollTop: 800 })
    expect(
      getMiddleClickAutoscrollScrollPosition({ ...base, scrollTop: 800, pointerY: 500 })
    ).toBeNull()
    expect(
      getMiddleClickAutoscrollScrollPosition({ ...base, pointerX: 0, elapsedMs: 0 })
    ).toBeNull()
  })
})

describe('cancelling gesture', () => {
  let cleanup: (() => void) | null = null

  afterEach(() => {
    cleanup?.()
    cleanup = null
    cancelMiddleClickAutoscroll()
    document.body.innerHTML = ''
  })

  function setup() {
    const scroller = document.createElement('div')
    document.body.appendChild(scroller)
    const button = document.createElement('button')
    button.textContent = 'Jump to latest'
    document.body.appendChild(button)
    const seen: string[] = []
    for (const type of ['mousedown', 'mouseup', 'click', 'auxclick', 'contextmenu'] as const) {
      button.addEventListener(type, () => {
        seen.push(type)
      })
    }
    cleanup = installMiddleClickAutoscroll(window)
    expect(beginMiddleClickAutoscroll({ scroller, clientX: 10, clientY: 10 })).toBe(true)
    return { scroller, button, seen }
  }

  // Real mouse events carry a click count; keyboard/programmatic clicks pass detail 0 explicitly.
  const fire = (target: Element, type: string, button: number, detail = 1): MouseEvent => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button, detail })
    target.dispatchEvent(event)
    return event
  }

  const indicator = (): Element | null =>
    document.querySelector('[data-middle-click-autoscroll-indicator]')

  it('consumes the cancelling press and its follow-ups for a left click', () => {
    const { button, seen } = setup()

    const down = fire(button, 'mousedown', 0)
    expect(down.defaultPrevented).toBe(true)
    expect(indicator()).toBeNull()
    expect(seen).toEqual([])

    expect(fire(button, 'mouseup', 0).defaultPrevented).toBe(true)
    expect(fire(button, 'click', 0).defaultPrevented).toBe(true)
    expect(seen).toEqual([])

    // The gesture is over, so a later click reaches its target again.
    expect(fire(button, 'click', 0).defaultPrevented).toBe(false)
    expect(seen).toEqual(['click'])
  })

  it('consumes the cancelling press and its follow-ups for a right click', () => {
    const { button, seen } = setup()

    expect(fire(button, 'mousedown', 2).defaultPrevented).toBe(true)
    expect(indicator()).toBeNull()
    expect(fire(button, 'contextmenu', 2).defaultPrevented).toBe(true)
    expect(fire(button, 'mouseup', 2).defaultPrevented).toBe(true)
    expect(seen).toEqual([])
  })

  it('releases stale right-button cancellation on the next press so a fresh right-click reaches its target', () => {
    const { button, seen } = setup()
    for (const type of ['pointerdown', 'pointerup'] as const) {
      button.addEventListener(type, () => {
        seen.push(type)
      })
    }
    const firePointer = (type: string, buttonNumber: number): PointerEvent => {
      const event = new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        button: buttonNumber,
        pointerType: 'mouse'
      })
      button.dispatchEvent(event)
      return event
    }

    // A pointerdown-claimed right press cancels: its compat mousedown and every
    // follow-up of that gesture stay consumed (no intervening pointerdown).
    expect(firePointer('pointerdown', 2).defaultPrevented).toBe(true)
    expect(indicator()).toBeNull()
    expect(fire(button, 'mousedown', 2).defaultPrevented).toBe(true)
    expect(fire(button, 'contextmenu', 2).defaultPrevented).toBe(true)
    expect(firePointer('pointerup', 2).defaultPrevented).toBe(true)
    expect(fire(button, 'mouseup', 2).defaultPrevented).toBe(true)
    expect(fire(button, 'auxclick', 2).defaultPrevented).toBe(true)
    expect(seen).toEqual([])

    // A fresh right press has no session: its pointerdown releases the stale
    // cancellation, so mousedown/contextmenu reach the target again.
    expect(firePointer('pointerdown', 2).defaultPrevented).toBe(false)
    expect(fire(button, 'mousedown', 2).defaultPrevented).toBe(false)
    expect(fire(button, 'contextmenu', 2).defaultPrevented).toBe(false)
    expect(firePointer('pointerup', 2).defaultPrevented).toBe(false)
    expect(fire(button, 'mouseup', 2).defaultPrevented).toBe(false)
    expect(fire(button, 'auxclick', 2).defaultPrevented).toBe(false)
    expect(seen).toEqual([
      'pointerdown',
      'mousedown',
      'contextmenu',
      'pointerup',
      'mouseup',
      'auxclick'
    ])
  })

  it('releases stale right-button cancellation from a mousedown canceller on the next pointerdown', () => {
    const { button, seen } = setup()

    expect(fire(button, 'mousedown', 2).defaultPrevented).toBe(true)
    expect(indicator()).toBeNull()
    expect(fire(button, 'contextmenu', 2).defaultPrevented).toBe(true)
    expect(fire(button, 'mouseup', 2).defaultPrevented).toBe(true)
    expect(fire(button, 'auxclick', 2).defaultPrevented).toBe(true)
    expect(seen).toEqual([])

    const down = new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      button: 2,
      pointerType: 'mouse'
    })
    button.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(false)
    expect(fire(button, 'mousedown', 2).defaultPrevented).toBe(false)
    expect(fire(button, 'contextmenu', 2).defaultPrevented).toBe(false)
    expect(seen).toEqual(['mousedown', 'contextmenu'])
  })

  const firePointerWithId = (
    target: Element,
    type: string,
    buttonNumber: number,
    pointerType: string,
    pointerId: number
  ): PointerEvent => {
    const event = new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      button: buttonNumber,
      detail: 1,
      pointerType,
      pointerId
    })
    target.dispatchEvent(event)
    return event
  }

  it('keeps cancelling ownership when another pointer presses before the mouse release and click', () => {
    const { button, seen } = setup()
    for (const type of ['pointerdown', 'pointerup'] as const) {
      button.addEventListener(type, () => {
        seen.push(type)
      })
    }

    // The mouse press cancels; the pen press before the mouse release is an
    // independent gesture: it reaches its target but must not steal ownership.
    expect(firePointerWithId(button, 'pointerdown', 0, 'mouse', 11).defaultPrevented).toBe(true)
    expect(indicator()).toBeNull()
    expect(firePointerWithId(button, 'pointerdown', 0, 'pen', 22).defaultPrevented).toBe(false)
    expect(firePointerWithId(button, 'pointerup', 0, 'pen', 22).defaultPrevented).toBe(false)
    // The pen's pointerId-less compat release/click also pass untouched.
    expect(fire(button, 'mouseup', 0).defaultPrevented).toBe(false)
    expect(fire(button, 'click', 0).defaultPrevented).toBe(false)
    expect(seen).toEqual(['pointerdown', 'pointerup', 'mouseup', 'click'])
    seen.length = 0

    // The cancelling mouse follow-ups stay consumed through the click.
    expect(fire(button, 'mousedown', 0).defaultPrevented).toBe(true)
    expect(firePointerWithId(button, 'pointerup', 0, 'mouse', 11).defaultPrevented).toBe(true)
    expect(fire(button, 'mouseup', 0).defaultPrevented).toBe(true)
    expect(fire(button, 'click', 0).defaultPrevented).toBe(true)
    expect(seen).toEqual([])
  })

  it('keeps a mousedown canceller ownership when another pointer presses before its release', () => {
    const { button, seen } = setup()
    for (const type of ['pointerdown', 'pointerup'] as const) {
      button.addEventListener(type, () => {
        seen.push(type)
      })
    }

    // A compat-mousedown canceller has no pointerId to match, so a pen press
    // before the mouse release must not release its ownership either.
    expect(fire(button, 'mousedown', 0).defaultPrevented).toBe(true)
    expect(firePointerWithId(button, 'pointerdown', 0, 'pen', 22).defaultPrevented).toBe(false)
    expect(firePointerWithId(button, 'pointerup', 0, 'pen', 22).defaultPrevented).toBe(false)
    // The pen's pointerId-less compat release/click also pass untouched.
    expect(fire(button, 'mouseup', 0).defaultPrevented).toBe(false)
    expect(fire(button, 'click', 0).defaultPrevented).toBe(false)
    expect(seen).toEqual(['pointerdown', 'pointerup', 'mouseup', 'click'])
    seen.length = 0

    expect(fire(button, 'mouseup', 0).defaultPrevented).toBe(true)
    expect(fire(button, 'click', 0).defaultPrevented).toBe(true)
    expect(seen).toEqual([])
  })

  it('lets the foreign pointer compat mousedown pass before its release while the owner stays consumed', () => {
    const { button, seen } = setup()
    for (const type of ['pointerdown', 'pointerup'] as const) {
      button.addEventListener(type, () => {
        seen.push(type)
      })
    }

    // The mouse press cancels on pointerdown; claiming it prevents the owner
    // compat mousedown in Chromium, so there is none to consume. The pen press
    // is independent, so its compat mousedown (before its pointerup, with no
    // pointerId to identify it) must pass untouched too.
    expect(firePointerWithId(button, 'pointerdown', 0, 'mouse', 11).defaultPrevented).toBe(true)
    expect(firePointerWithId(button, 'pointerdown', 0, 'pen', 22).defaultPrevented).toBe(false)
    expect(fire(button, 'mousedown', 0).defaultPrevented).toBe(false)
    expect(firePointerWithId(button, 'pointerup', 0, 'pen', 22).defaultPrevented).toBe(false)
    expect(fire(button, 'mouseup', 0).defaultPrevented).toBe(false)
    expect(fire(button, 'click', 0).defaultPrevented).toBe(false)
    expect(seen).toEqual(['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'])
    seen.length = 0

    // The cancelling mouse follow-ups stay consumed through the click.
    expect(firePointerWithId(button, 'pointerup', 0, 'mouse', 11).defaultPrevented).toBe(true)
    expect(fire(button, 'mouseup', 0).defaultPrevented).toBe(true)
    expect(fire(button, 'click', 0).defaultPrevented).toBe(true)
    expect(seen).toEqual([])
  })

  it('lets a foreign compat mousedown pass for a mousedown canceller too', () => {
    const { button, seen } = setup()
    for (const type of ['pointerdown', 'pointerup'] as const) {
      button.addEventListener(type, () => {
        seen.push(type)
      })
    }

    // A compat-mousedown canceller has already consumed its own mousedown, so
    // the pen's later pointerId-less mousedown is the foreign one and passes.
    expect(fire(button, 'mousedown', 0).defaultPrevented).toBe(true)
    expect(firePointerWithId(button, 'pointerdown', 0, 'pen', 22).defaultPrevented).toBe(false)
    expect(fire(button, 'mousedown', 0).defaultPrevented).toBe(false)
    expect(firePointerWithId(button, 'pointerup', 0, 'pen', 22).defaultPrevented).toBe(false)
    expect(fire(button, 'mouseup', 0).defaultPrevented).toBe(false)
    expect(fire(button, 'click', 0).defaultPrevented).toBe(false)
    expect(seen).toEqual(['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'])
    seen.length = 0

    expect(fire(button, 'mouseup', 0).defaultPrevented).toBe(true)
    expect(fire(button, 'click', 0).defaultPrevented).toBe(true)
    expect(seen).toEqual([])
  })

  it('lets a repeat foreign tap pass after its PointerEvent click while the owner stays held', () => {
    const { button, seen } = setup()
    for (const type of ['pointerdown', 'pointerup'] as const) {
      button.addEventListener(type, () => {
        seen.push(type)
      })
    }

    // The mouse press cancels on pointerdown and stays held; the pen taps
    // twice. In Chromium its click is a PointerEvent carrying its pointerId,
    // which must end the foreign gesture so the second tap is foreign again.
    expect(firePointerWithId(button, 'pointerdown', 0, 'mouse', 11).defaultPrevented).toBe(true)
    for (let tap = 0; tap < 2; tap++) {
      expect(firePointerWithId(button, 'pointerdown', 0, 'pen', 22).defaultPrevented).toBe(false)
      expect(fire(button, 'mousedown', 0).defaultPrevented).toBe(false)
      expect(firePointerWithId(button, 'pointerup', 0, 'pen', 22).defaultPrevented).toBe(false)
      expect(fire(button, 'mouseup', 0).defaultPrevented).toBe(false)
      expect(firePointerWithId(button, 'click', 0, 'pen', 22).defaultPrevented).toBe(false)
    }
    expect(seen).toEqual([
      'pointerdown',
      'mousedown',
      'pointerup',
      'mouseup',
      'click',
      'pointerdown',
      'mousedown',
      'pointerup',
      'mouseup',
      'click'
    ])
    seen.length = 0

    // The cancelling mouse follow-ups stay consumed through the click.
    expect(firePointerWithId(button, 'pointerup', 0, 'mouse', 11).defaultPrevented).toBe(true)
    expect(fire(button, 'mouseup', 0).defaultPrevented).toBe(true)
    expect(firePointerWithId(button, 'click', 0, 'mouse', 11).defaultPrevented).toBe(true)
    expect(seen).toEqual([])
  })

  it('expires a pending foreign click when the owner releases and no foreign click arrives', () => {
    const { button, seen } = setup()
    for (const type of ['pointerdown', 'pointerup'] as const) {
      button.addEventListener(type, () => {
        seen.push(type)
      })
    }

    expect(firePointerWithId(button, 'pointerdown', 0, 'mouse', 11).defaultPrevented).toBe(true)
    expect(fire(button, 'mousedown', 0).defaultPrevented).toBe(true)
    expect(firePointerWithId(button, 'pointerdown', 0, 'pen', 22).defaultPrevented).toBe(false)
    expect(firePointerWithId(button, 'pointerup', 0, 'pen', 22).defaultPrevented).toBe(false)
    // The pen produces a compat mouseup but no click; its pending click must not swallow the owner's.
    expect(fire(button, 'mouseup', 0).defaultPrevented).toBe(false)
    expect(seen).toEqual(['pointerdown', 'pointerup', 'mouseup'])
    seen.length = 0

    expect(firePointerWithId(button, 'pointerup', 0, 'mouse', 11).defaultPrevented).toBe(true)
    expect(fire(button, 'mouseup', 0).defaultPrevented).toBe(true)
    expect(fire(button, 'click', 0).defaultPrevented).toBe(true)
    expect(seen).toEqual([])
  })

  it('releases stale right-button cancellation on a fresh press from the same pointer when no auxclick arrives', () => {
    const { button, seen } = setup()

    // Right press cancels with no auxclick (e.g. it never fires), leaving stale ownership.
    expect(firePointerWithId(button, 'pointerdown', 2, 'mouse', 11).defaultPrevented).toBe(true)
    expect(fire(button, 'mousedown', 2).defaultPrevented).toBe(true)
    expect(fire(button, 'contextmenu', 2).defaultPrevented).toBe(true)
    expect(firePointerWithId(button, 'pointerup', 2, 'mouse', 11).defaultPrevented).toBe(true)
    expect(fire(button, 'mouseup', 2).defaultPrevented).toBe(true)
    expect(seen).toEqual([])

    // A fresh right press from the same pointer releases it.
    expect(firePointerWithId(button, 'pointerdown', 2, 'mouse', 11).defaultPrevented).toBe(false)
    expect(fire(button, 'mousedown', 2).defaultPrevented).toBe(false)
    expect(fire(button, 'contextmenu', 2).defaultPrevented).toBe(false)
    expect(seen).toEqual(['mousedown', 'contextmenu'])
  })

  it('lets a chorded fresh right press reach its target with no new pointerdown after the cancelling release', () => {
    const { button, seen } = setup()

    // The initiating middle button stays held; a chorded right press has no
    // pointerdown/pointerup of its own, so mousedown cancels and mouseup releases.
    expect(fire(button, 'mousedown', 2).defaultPrevented).toBe(true)
    expect(fire(button, 'contextmenu', 2).defaultPrevented).toBe(true)
    expect(fire(button, 'mouseup', 2).defaultPrevented).toBe(true)
    expect(seen).toEqual([])

    // A fresh right press while middle stays held has no new pointerdown; its
    // mousedown is a new gesture, not a follow-up of the released canceller.
    expect(fire(button, 'mousedown', 2).defaultPrevented).toBe(false)
    expect(fire(button, 'contextmenu', 2).defaultPrevented).toBe(false)
    expect(fire(button, 'mouseup', 2).defaultPrevented).toBe(false)
    expect(fire(button, 'auxclick', 2).defaultPrevented).toBe(false)
    expect(seen).toEqual(['mousedown', 'contextmenu', 'mouseup', 'auxclick'])
  })

  it('lets a keyboard click reach its target while the cancelling mouse follow-ups stay consumed', () => {
    const { button, seen } = setup()

    // A left mouse press cancels; its follow-ups are still pending.
    expect(firePointerWithId(button, 'pointerdown', 0, 'mouse', 11).defaultPrevented).toBe(true)
    expect(fire(button, 'mousedown', 0).defaultPrevented).toBe(true)
    expect(seen).toEqual([])

    // Enter on the already-focused button is a detail-0 click with no pointer
    // press: it reaches the button and does not clear the mouse ownership.
    const keyboardClick = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      button: 0,
      detail: 0
    })
    button.dispatchEvent(keyboardClick)
    expect(keyboardClick.defaultPrevented).toBe(false)
    expect(seen).toEqual(['click'])

    // The real cancelling mouse release and click stay consumed.
    expect(firePointerWithId(button, 'pointerup', 0, 'mouse', 11).defaultPrevented).toBe(true)
    expect(fire(button, 'mouseup', 0).defaultPrevented).toBe(true)
    expect(fire(button, 'click', 0).defaultPrevented).toBe(true)
    expect(seen).toEqual(['click'])
  })

  it('keeps the session armed on the initiating middle release, then consumes a cancelling middle press', () => {
    const { scroller, button, seen } = setup()

    const release = fire(scroller, 'mouseup', 1)
    expect(release.defaultPrevented).toBe(true)
    expect(indicator()).not.toBeNull()

    expect(fire(button, 'mousedown', 1).defaultPrevented).toBe(true)
    expect(indicator()).toBeNull()
    expect(fire(button, 'mouseup', 1).defaultPrevented).toBe(true)
    expect(fire(button, 'auxclick', 1).defaultPrevented).toBe(true)
    expect(seen).toEqual([])
  })

  it('claims a cancelling mouse press on pointerdown, before target pointer handlers, and keeps consuming compat follow-ups', () => {
    const { button, seen } = setup()
    for (const type of ['pointerdown', 'pointerup'] as const) {
      button.addEventListener(type, () => {
        seen.push(type)
      })
    }
    const firePointer = (type: string, buttonNumber: number, pointerType: string): PointerEvent => {
      const event = new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        button: buttonNumber,
        pointerType
      })
      button.dispatchEvent(event)
      return event
    }

    // A touch press is not claimed on pointerdown; the session stays armed.
    firePointer('pointerdown', 0, 'touch')
    expect(indicator()).not.toBeNull()
    expect(seen).toEqual(['pointerdown'])
    seen.length = 0

    // A mouse press is claimed at window capture, so target pointer handlers never run.
    const down = firePointer('pointerdown', 0, 'mouse')
    expect(down.defaultPrevented).toBe(true)
    expect(indicator()).toBeNull()
    expect(seen).toEqual([])

    // The compat mousedown and the pointer/mouse releases remain consumed follow-ups.
    expect(fire(button, 'mousedown', 0).defaultPrevented).toBe(true)
    expect(firePointer('pointerup', 0, 'mouse').defaultPrevented).toBe(true)
    expect(fire(button, 'mouseup', 0).defaultPrevented).toBe(true)
    expect(fire(button, 'click', 0).defaultPrevented).toBe(true)
    expect(seen).toEqual([])
  })
})

describe('cancelling side-button gesture vs mouse history', () => {
  const uninstalls: (() => void)[] = []

  afterEach(() => {
    for (const uninstall of uninstalls.splice(0)) {
      uninstall()
    }
    cancelMiddleClickAutoscroll()
    document.body.innerHTML = ''
  })

  const fire = (target: Element, type: string, button: number): MouseEvent => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button })
    target.dispatchEvent(event)
    return event
  }

  const indicator = (): Element | null =>
    document.querySelector('[data-middle-click-autoscroll-indicator]')

  it('cancels autoscroll without navigating history in either install order, then navigates when inactive', () => {
    const scroller = document.createElement('div')
    const chrome = document.createElement('div')
    document.body.append(scroller, chrome)
    const navigated: string[] = []
    const onNavigate = (direction: 'back' | 'forward'): void => {
      navigated.push(direction)
    }
    const firePointer = (type: string, button: number): void => {
      chrome.dispatchEvent(
        new PointerEvent(type, { bubbles: true, cancelable: true, button, pointerType: 'mouse' })
      )
    }
    const cancelGesture = (button: number): void => {
      expect(beginMiddleClickAutoscroll({ scroller, clientX: 10, clientY: 10 })).toBe(true)
      expect(indicator()).not.toBeNull()
      // Real order: pointerdown, mousedown, pointerup, mouseup, auxclick.
      firePointer('pointerdown', button)
      expect(indicator()).toBeNull()
      fire(chrome, 'mousedown', button)
      firePointer('pointerup', button)
      fire(chrome, 'mouseup', button)
      fire(chrome, 'auxclick', button)
    }
    const navigateGesture = (button: number): void => {
      firePointer('pointerdown', button)
      fire(chrome, 'mousedown', button)
      firePointer('pointerup', button)
      fire(chrome, 'mouseup', button)
      fire(chrome, 'auxclick', button)
    }

    // History installed first (the previous app order): its capture listener runs
    // before autoscroll can stop propagation, so ownership must come from its checks.
    uninstalls.push(installMouseHistoryButtons(window, onNavigate))
    uninstalls.push(installMiddleClickAutoscroll(window))
    cancelGesture(3)
    cancelGesture(4)
    expect(navigated).toEqual([])

    // With no autoscroll active, the same side buttons still step history.
    navigateGesture(3)
    navigateGesture(4)
    expect(navigated).toEqual(['back', 'forward'])

    for (const uninstall of uninstalls.splice(0)) {
      uninstall()
    }

    // Autoscroll installed first (the current app order) must hold too.
    uninstalls.push(installMiddleClickAutoscroll(window))
    uninstalls.push(installMouseHistoryButtons(window, onNavigate))
    cancelGesture(3)
    expect(navigated).toEqual(['back', 'forward'])
    navigateGesture(4)
    expect(navigated).toEqual(['back', 'forward', 'forward'])
  })
})
