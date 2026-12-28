// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { beginPaneDragFromPointerDown } from './pane-drag-pointer'
import {
  createDragReorderState,
  type DragReorderCallbacks,
  type DragReorderState
} from './pane-drag-reorder'

function createDragFixture() {
  const root = document.createElement('div')
  const handle = document.createElement('div')
  handle.className = 'pane-title-bar'
  const titleButton = document.createElement('button')
  titleButton.type = 'button'
  titleButton.className = 'pane-title-text'
  titleButton.textContent = 'Shell'
  handle.appendChild(titleButton)
  document.body.append(root, handle)

  const capturedPointerIds = new Set<number>()
  const setPointerCapture = vi.fn((id: number) => {
    capturedPointerIds.add(id)
  })
  const hasPointerCapture = vi.fn((id: number) => capturedPointerIds.has(id))
  const releasePointerCapture = vi.fn((id: number) => {
    capturedPointerIds.delete(id)
  })
  const originalDescriptors = {
    setPointerCapture: Object.getOwnPropertyDescriptor(document.body, 'setPointerCapture'),
    hasPointerCapture: Object.getOwnPropertyDescriptor(document.body, 'hasPointerCapture'),
    releasePointerCapture: Object.getOwnPropertyDescriptor(document.body, 'releasePointerCapture')
  }
  Object.defineProperty(document.body, 'setPointerCapture', {
    configurable: true,
    value: setPointerCapture
  })
  Object.defineProperty(document.body, 'hasPointerCapture', {
    configurable: true,
    value: hasPointerCapture
  })
  Object.defineProperty(document.body, 'releasePointerCapture', {
    configurable: true,
    value: releasePointerCapture
  })
  const restore = (): void => {
    for (const [key, descriptor] of Object.entries(originalDescriptors)) {
      if (descriptor) {
        Object.defineProperty(document.body, key, descriptor)
      } else {
        Reflect.deleteProperty(document.body, key)
      }
    }
  }

  const drop = vi.fn()
  const end = vi.fn()
  const onDragActiveChange = vi.fn()
  const state: DragReorderState = createDragReorderState()
  const callbacks: DragReorderCallbacks = {
    getPanes: () => new Map(),
    getRoot: () => root,
    isDestroyed: () => false,
    safeFit: vi.fn(),
    applyActivePaneStyles: vi.fn(),
    refitPanesUnder: vi.fn(),
    onDragActiveChange,
    beginExternalPaneDrag: () => ({
      resolve: () => ({
        id: 'external-target',
        rect: new DOMRect(0, 0, 120, 40),
        drop
      }),
      end
    })
  }

  return {
    root,
    handle,
    titleButton,
    state,
    callbacks,
    drop,
    end,
    onDragActiveChange,
    setPointerCapture,
    releasePointerCapture,
    restore
  }
}

function createPointerEvent(
  type: string,
  init: PointerEventInit & { pointerId: number }
): PointerEvent {
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    isPrimary: true,
    ...init
  })
}

describe('beginPaneDragFromPointerDown pointer capture and click suppression', () => {
  let cleanupDrag: (() => void) | null = null
  let restoreFixture: (() => void) | null = null

  afterEach(() => {
    cleanupDrag?.()
    cleanupDrag = null
    restoreFixture?.()
    restoreFixture = null
    document.body.replaceChildren()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('ignores bubbling lostpointercapture from the title button when capture moves to body', () => {
    const fixture = createDragFixture()
    restoreFixture = fixture.restore
    const pointerId = 7
    const downEvent = createPointerEvent('pointerdown', {
      pointerId,
      clientX: 10,
      clientY: 10
    })
    Object.defineProperty(downEvent, 'target', { value: fixture.titleButton })

    cleanupDrag = beginPaneDragFromPointerDown(
      fixture.handle,
      1,
      fixture.state,
      fixture.callbacks,
      downEvent
    )
    expect(cleanupDrag).not.toBeNull()
    expect(fixture.setPointerCapture).not.toHaveBeenCalled()

    window.dispatchEvent(createPointerEvent('pointermove', { pointerId, clientX: 24, clientY: 10 }))
    expect(fixture.setPointerCapture).toHaveBeenCalledWith(pointerId)
    expect(fixture.root.classList.contains('is-pane-dragging')).toBe(true)
    expect(fixture.state.dragSourcePaneId).toBe(1)

    // Touch/pen implicit capture on the title button fires a bubbling lostpointercapture when body takes capture.
    fixture.titleButton.dispatchEvent(createPointerEvent('lostpointercapture', { pointerId }))

    expect(fixture.root.classList.contains('is-pane-dragging')).toBe(true)
    expect(fixture.state.dragSourcePaneId).toBe(1)
    expect(fixture.onDragActiveChange).toHaveBeenCalledTimes(1)
    expect(fixture.onDragActiveChange).toHaveBeenCalledWith(true)
    expect(fixture.end).not.toHaveBeenCalled()

    window.dispatchEvent(createPointerEvent('pointerup', { pointerId, clientX: 30, clientY: 10 }))
    expect(fixture.drop).toHaveBeenCalledTimes(1)
    expect(fixture.end).toHaveBeenCalledTimes(1)
    expect(fixture.onDragActiveChange).toHaveBeenLastCalledWith(false)
    expect(fixture.root.classList.contains('is-pane-dragging')).toBe(false)
    expect(fixture.releasePointerCapture).toHaveBeenCalledWith(pointerId)
  })

  it('cancels the drag when document.body itself loses pointer capture for the active pointer', () => {
    const fixture = createDragFixture()
    restoreFixture = fixture.restore
    const pointerId = 9
    const downEvent = createPointerEvent('pointerdown', {
      pointerId,
      clientX: 10,
      clientY: 10
    })
    Object.defineProperty(downEvent, 'target', { value: fixture.titleButton })

    cleanupDrag = beginPaneDragFromPointerDown(
      fixture.handle,
      1,
      fixture.state,
      fixture.callbacks,
      downEvent
    )

    window.dispatchEvent(createPointerEvent('pointermove', { pointerId, clientX: 24, clientY: 10 }))
    expect(fixture.root.classList.contains('is-pane-dragging')).toBe(true)

    // Unrelated pointer losing capture on body must not cancel the active drag.
    document.body.dispatchEvent(
      createPointerEvent('lostpointercapture', { pointerId: pointerId + 1 })
    )
    expect(fixture.root.classList.contains('is-pane-dragging')).toBe(true)

    // Capture loss on body itself for the active pointer must cancel the drag without committing a drop.
    document.body.dispatchEvent(createPointerEvent('lostpointercapture', { pointerId }))

    expect(fixture.root.classList.contains('is-pane-dragging')).toBe(false)
    expect(fixture.state.dragSourcePaneId).toBeNull()
    expect(fixture.state.cleanupActiveDrag).toBeNull()
    expect(fixture.onDragActiveChange).toHaveBeenLastCalledWith(false)
    expect(fixture.end).toHaveBeenCalledTimes(1)
    expect(fixture.drop).not.toHaveBeenCalled()

    window.dispatchEvent(createPointerEvent('pointerup', { pointerId, clientX: 30, clientY: 10 }))
    expect(fixture.drop).not.toHaveBeenCalled()
  })

  it('keeps keyboard and unrelated pointer clicks out of click suppression after Escape', () => {
    const fixture = createDragFixture()
    restoreFixture = fixture.restore
    const pointerId = 11
    const otherButton = document.createElement('button')
    document.body.appendChild(otherButton)
    const onOtherButtonClick = vi.fn()
    const onTitleButtonClick = vi.fn()
    otherButton.addEventListener('click', onOtherButtonClick)
    fixture.titleButton.addEventListener('click', onTitleButtonClick)

    const downEvent = createPointerEvent('pointerdown', {
      pointerId,
      clientX: 10,
      clientY: 10
    })
    Object.defineProperty(downEvent, 'target', { value: fixture.titleButton })

    cleanupDrag = beginPaneDragFromPointerDown(
      fixture.handle,
      1,
      fixture.state,
      fixture.callbacks,
      downEvent
    )
    window.dispatchEvent(createPointerEvent('pointermove', { pointerId, clientX: 24, clientY: 10 }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    expect(fixture.root.classList.contains('is-pane-dragging')).toBe(false)

    // Keyboard activation before pointer release must go through without clearing suppression.
    const keyboardClick = new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 })
    otherButton.dispatchEvent(keyboardClick)
    expect(keyboardClick.defaultPrevented).toBe(false)
    expect(onOtherButtonClick).toHaveBeenCalledTimes(1)

    // Click from a different pointer must also go through without clearing suppression.
    const otherPointerClick = createPointerEvent('click', {
      pointerId: pointerId + 1,
      detail: 1
    })
    otherButton.dispatchEvent(otherPointerClick)
    expect(otherPointerClick.defaultPrevented).toBe(false)
    expect(onOtherButtonClick).toHaveBeenCalledTimes(2)

    // Releasing the dragged pointer still suppresses its trailing click on the title button.
    window.dispatchEvent(createPointerEvent('pointerup', { pointerId, clientX: 24, clientY: 10 }))
    const trailingPointerClick = createPointerEvent('click', { pointerId, detail: 1 })
    fixture.titleButton.dispatchEvent(trailingPointerClick)
    expect(trailingPointerClick.defaultPrevented).toBe(true)
    expect(onTitleButtonClick).not.toHaveBeenCalled()
  })

  it('cleans up click suppression after pointer release when no trailing click fires', () => {
    vi.useFakeTimers()
    const fixture = createDragFixture()
    restoreFixture = fixture.restore
    const pointerId = 13
    const onTitleButtonClick = vi.fn()
    fixture.titleButton.addEventListener('click', onTitleButtonClick)

    const downEvent = createPointerEvent('pointerdown', {
      pointerId,
      clientX: 10,
      clientY: 10
    })
    Object.defineProperty(downEvent, 'target', { value: fixture.titleButton })

    cleanupDrag = beginPaneDragFromPointerDown(
      fixture.handle,
      1,
      fixture.state,
      fixture.callbacks,
      downEvent
    )
    window.dispatchEvent(createPointerEvent('pointermove', { pointerId, clientX: 24, clientY: 10 }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    window.dispatchEvent(createPointerEvent('pointerup', { pointerId, clientX: 24, clientY: 10 }))

    // No click fires synchronously; the scheduled cleanup tears down the suppressor.
    vi.runAllTimers()

    const laterClick = createPointerEvent('click', { pointerId, detail: 1 })
    fixture.titleButton.dispatchEvent(laterClick)
    expect(laterClick.defaultPrevented).toBe(false)
    expect(onTitleButtonClick).toHaveBeenCalledTimes(1)
  })

  it('does not clear Escape click suppression on another pointer or secondary-button pointerdown', () => {
    const fixture = createDragFixture()
    restoreFixture = fixture.restore
    const pointerId = 15
    const onTitleButtonClick = vi.fn()
    fixture.titleButton.addEventListener('click', onTitleButtonClick)

    const downEvent = createPointerEvent('pointerdown', {
      pointerId,
      buttons: 1,
      clientX: 10,
      clientY: 10
    })
    Object.defineProperty(downEvent, 'target', { value: fixture.titleButton })

    cleanupDrag = beginPaneDragFromPointerDown(
      fixture.handle,
      1,
      fixture.state,
      fixture.callbacks,
      downEvent
    )
    window.dispatchEvent(
      createPointerEvent('pointermove', { pointerId, buttons: 1, clientX: 24, clientY: 10 })
    )
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))

    // A different pointer pressing down while the dragged pointer is still held must not clear suppression.
    window.dispatchEvent(
      createPointerEvent('pointerdown', {
        pointerId: pointerId + 1,
        button: 0,
        buttons: 1,
        clientX: 40,
        clientY: 10
      })
    )
    // A secondary-button press reusing the same pointerId must also leave suppression active.
    window.dispatchEvent(
      createPointerEvent('pointerdown', {
        pointerId,
        button: 2,
        buttons: 3,
        clientX: 24,
        clientY: 10
      })
    )
    // Moving while the primary button is still pressed must keep suppression active.
    window.dispatchEvent(
      createPointerEvent('pointermove', { pointerId, buttons: 3, clientX: 26, clientY: 10 })
    )

    window.dispatchEvent(
      createPointerEvent('pointerup', { pointerId, buttons: 0, clientX: 26, clientY: 10 })
    )
    const trailingPointerClick = createPointerEvent('click', { pointerId, detail: 1 })
    fixture.titleButton.dispatchEvent(trailingPointerClick)
    expect(trailingPointerClick.defaultPrevented).toBe(true)
    expect(onTitleButtonClick).not.toHaveBeenCalled()
  })

  it('still suppresses a chorded primary release click after Escape and cleans up afterward', () => {
    const fixture = createDragFixture()
    restoreFixture = fixture.restore
    const pointerId = 17
    const onTitleButtonClick = vi.fn()
    fixture.titleButton.addEventListener('click', onTitleButtonClick)

    const downEvent = createPointerEvent('pointerdown', {
      pointerId,
      buttons: 1,
      clientX: 10,
      clientY: 10
    })
    Object.defineProperty(downEvent, 'target', { value: fixture.titleButton })

    cleanupDrag = beginPaneDragFromPointerDown(
      fixture.handle,
      1,
      fixture.state,
      fixture.callbacks,
      downEvent
    )
    window.dispatchEvent(
      createPointerEvent('pointermove', { pointerId, buttons: 1, clientX: 24, clientY: 10 })
    )
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))

    // Releasing primary while secondary stays down emits pointermove with buttons=2 before the click.
    window.dispatchEvent(
      createPointerEvent('pointermove', {
        pointerId,
        button: 0,
        buttons: 2,
        clientX: 24,
        clientY: 10
      })
    )
    const chordedTrailingClick = createPointerEvent('click', { pointerId, detail: 1 })
    fixture.titleButton.dispatchEvent(chordedTrailingClick)
    expect(chordedTrailingClick.defaultPrevented).toBe(true)
    expect(onTitleButtonClick).not.toHaveBeenCalled()

    // Subsequent genuine clicks are unaffected once the trailing click was consumed.
    const nextClick = createPointerEvent('click', { pointerId, detail: 1 })
    fixture.titleButton.dispatchEvent(nextClick)
    expect(nextClick.defaultPrevented).toBe(false)
    expect(onTitleButtonClick).toHaveBeenCalledTimes(1)
  })

  it('recovers from a missed Escape release when the pointer later moves unpressed', () => {
    vi.useFakeTimers()
    const fixture = createDragFixture()
    restoreFixture = fixture.restore
    const pointerId = 19
    const onTitleButtonClick = vi.fn()
    fixture.titleButton.addEventListener('click', onTitleButtonClick)

    const downEvent = createPointerEvent('pointerdown', {
      pointerId,
      buttons: 1,
      clientX: 10,
      clientY: 10
    })
    Object.defineProperty(downEvent, 'target', { value: fixture.titleButton })

    cleanupDrag = beginPaneDragFromPointerDown(
      fixture.handle,
      1,
      fixture.state,
      fixture.callbacks,
      downEvent
    )
    window.dispatchEvent(
      createPointerEvent('pointermove', { pointerId, buttons: 1, clientX: 24, clientY: 10 })
    )
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))

    // Pointer released outside the viewport (no pointerup/blur), then re-enters unpressed.
    window.dispatchEvent(
      createPointerEvent('pointermove', { pointerId, buttons: 0, clientX: 12, clientY: 10 })
    )
    vi.runAllTimers()

    const laterClick = createPointerEvent('click', { pointerId, detail: 1 })
    fixture.titleButton.dispatchEvent(laterClick)
    expect(laterClick.defaultPrevented).toBe(false)
    expect(onTitleButtonClick).toHaveBeenCalledTimes(1)
  })

  it('recovers from a missed Escape release on a fresh primary pointerdown without prior pointermove', () => {
    const fixture = createDragFixture()
    restoreFixture = fixture.restore
    const pointerId = 21
    const onTitleButtonClick = vi.fn()
    fixture.titleButton.addEventListener('click', onTitleButtonClick)

    const downEvent = createPointerEvent('pointerdown', {
      pointerId,
      clientX: 10,
      clientY: 10
    })
    Object.defineProperty(downEvent, 'target', { value: fixture.titleButton })

    cleanupDrag = beginPaneDragFromPointerDown(
      fixture.handle,
      1,
      fixture.state,
      fixture.callbacks,
      downEvent
    )
    window.dispatchEvent(createPointerEvent('pointermove', { pointerId, clientX: 24, clientY: 10 }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))

    // No pointerup, pointermove, or blur arrived; a new primary press of the same pointer clears suppression.
    window.dispatchEvent(
      createPointerEvent('pointerdown', { pointerId, button: 0, clientX: 10, clientY: 10 })
    )
    window.dispatchEvent(createPointerEvent('pointerup', { pointerId, clientX: 10, clientY: 10 }))
    const nextClick = createPointerEvent('click', { pointerId, detail: 1 })
    fixture.titleButton.dispatchEvent(nextClick)
    expect(nextClick.defaultPrevented).toBe(false)
    expect(onTitleButtonClick).toHaveBeenCalledTimes(1)
  })

  it('keeps click suppression until release after window blur while primary button remains held', () => {
    vi.useFakeTimers()
    const fixture = createDragFixture()
    restoreFixture = fixture.restore
    const pointerId = 23
    const onTitleButtonClick = vi.fn()
    fixture.titleButton.addEventListener('click', onTitleButtonClick)

    const downEvent = createPointerEvent('pointerdown', {
      pointerId,
      buttons: 1,
      clientX: 10,
      clientY: 10
    })
    Object.defineProperty(downEvent, 'target', { value: fixture.titleButton })

    cleanupDrag = beginPaneDragFromPointerDown(
      fixture.handle,
      1,
      fixture.state,
      fixture.callbacks,
      downEvent
    )
    window.dispatchEvent(
      createPointerEvent('pointermove', { pointerId, buttons: 1, clientX: 24, clientY: 10 })
    )
    expect(fixture.root.classList.contains('is-pane-dragging')).toBe(true)

    // Window blur cancels the drag while primary remains held; zero-delay timers must not expire suppression.
    window.dispatchEvent(new Event('blur'))
    expect(fixture.root.classList.contains('is-pane-dragging')).toBe(false)
    expect(fixture.drop).not.toHaveBeenCalled()
    vi.runAllTimers()

    // Moving while primary is still held keeps suppression active until release.
    window.dispatchEvent(
      createPointerEvent('pointermove', { pointerId, buttons: 1, clientX: 12, clientY: 10 })
    )
    vi.runAllTimers()

    window.dispatchEvent(
      createPointerEvent('pointerup', { pointerId, buttons: 0, clientX: 12, clientY: 10 })
    )
    const trailingClick = createPointerEvent('click', { pointerId, detail: 1 })
    fixture.titleButton.dispatchEvent(trailingClick)
    expect(trailingClick.defaultPrevented).toBe(true)
    expect(onTitleButtonClick).not.toHaveBeenCalled()

    // Genuine clicks afterward are unaffected.
    const laterClick = createPointerEvent('click', { pointerId, detail: 1 })
    fixture.titleButton.dispatchEvent(laterClick)
    expect(laterClick.defaultPrevented).toBe(false)
    expect(onTitleButtonClick).toHaveBeenCalledTimes(1)
  })

  it('recovers from a missed release after window blur on unpressed pointermove or fresh primary press', () => {
    vi.useFakeTimers()
    const fixture = createDragFixture()
    restoreFixture = fixture.restore
    const pointerId = 25
    const onTitleButtonClick = vi.fn()
    fixture.titleButton.addEventListener('click', onTitleButtonClick)

    // Path 1: missed release followed by unpressed pointermove.
    const downEvent1 = createPointerEvent('pointerdown', {
      pointerId,
      buttons: 1,
      clientX: 10,
      clientY: 10
    })
    Object.defineProperty(downEvent1, 'target', { value: fixture.titleButton })
    cleanupDrag = beginPaneDragFromPointerDown(
      fixture.handle,
      1,
      fixture.state,
      fixture.callbacks,
      downEvent1
    )
    window.dispatchEvent(
      createPointerEvent('pointermove', { pointerId, buttons: 1, clientX: 24, clientY: 10 })
    )
    window.dispatchEvent(new Event('blur'))
    window.dispatchEvent(
      createPointerEvent('pointermove', { pointerId, buttons: 0, clientX: 12, clientY: 10 })
    )
    vi.runAllTimers()

    const clickAfterMove = createPointerEvent('click', { pointerId, detail: 1 })
    fixture.titleButton.dispatchEvent(clickAfterMove)
    expect(clickAfterMove.defaultPrevented).toBe(false)
    expect(onTitleButtonClick).toHaveBeenCalledTimes(1)

    // Path 2: missed release without pointermove, cleared by a fresh primary pointerdown.
    const downEvent2 = createPointerEvent('pointerdown', {
      pointerId,
      buttons: 1,
      clientX: 10,
      clientY: 10
    })
    Object.defineProperty(downEvent2, 'target', { value: fixture.titleButton })
    cleanupDrag = beginPaneDragFromPointerDown(
      fixture.handle,
      1,
      fixture.state,
      fixture.callbacks,
      downEvent2
    )
    window.dispatchEvent(
      createPointerEvent('pointermove', { pointerId, buttons: 1, clientX: 24, clientY: 10 })
    )
    window.dispatchEvent(new Event('blur'))

    window.dispatchEvent(
      createPointerEvent('pointerdown', {
        pointerId,
        button: 0,
        buttons: 1,
        clientX: 10,
        clientY: 10
      })
    )
    window.dispatchEvent(
      createPointerEvent('pointerup', { pointerId, buttons: 0, clientX: 10, clientY: 10 })
    )
    const clickAfterPress = createPointerEvent('click', { pointerId, detail: 1 })
    fixture.titleButton.dispatchEvent(clickAfterPress)
    expect(clickAfterPress.defaultPrevented).toBe(false)
    expect(onTitleButtonClick).toHaveBeenCalledTimes(2)
  })

  it('keeps click suppression until release after lostpointercapture while primary button remains held', () => {
    vi.useFakeTimers()
    const fixture = createDragFixture()
    restoreFixture = fixture.restore
    const pointerId = 27
    const onTitleButtonClick = vi.fn()
    fixture.titleButton.addEventListener('click', onTitleButtonClick)

    const downEvent = createPointerEvent('pointerdown', {
      pointerId,
      buttons: 1,
      clientX: 10,
      clientY: 10
    })
    Object.defineProperty(downEvent, 'target', { value: fixture.titleButton })

    cleanupDrag = beginPaneDragFromPointerDown(
      fixture.handle,
      1,
      fixture.state,
      fixture.callbacks,
      downEvent
    )
    window.dispatchEvent(
      createPointerEvent('pointermove', { pointerId, buttons: 1, clientX: 24, clientY: 10 })
    )
    document.body.dispatchEvent(createPointerEvent('lostpointercapture', { pointerId, buttons: 1 }))
    // A subsequent blur while the button is still held must not clear release-waiting suppression.
    window.dispatchEvent(new Event('blur'))
    vi.runAllTimers()

    window.dispatchEvent(
      createPointerEvent('pointerup', { pointerId, buttons: 0, clientX: 10, clientY: 10 })
    )
    const trailingClick = createPointerEvent('click', { pointerId, detail: 1 })
    fixture.titleButton.dispatchEvent(trailingClick)
    expect(trailingClick.defaultPrevented).toBe(true)
    expect(onTitleButtonClick).not.toHaveBeenCalled()

    const laterClick = createPointerEvent('click', { pointerId, detail: 1 })
    fixture.titleButton.dispatchEvent(laterClick)
    expect(laterClick.defaultPrevented).toBe(false)
    expect(onTitleButtonClick).toHaveBeenCalledTimes(1)
  })

  it('does not install click suppression when blur occurs before the drag threshold is reached', () => {
    const fixture = createDragFixture()
    restoreFixture = fixture.restore
    const pointerId = 29
    const onTitleButtonClick = vi.fn()
    fixture.titleButton.addEventListener('click', onTitleButtonClick)

    const downEvent = createPointerEvent('pointerdown', {
      pointerId,
      buttons: 1,
      clientX: 10,
      clientY: 10
    })
    Object.defineProperty(downEvent, 'target', { value: fixture.titleButton })

    cleanupDrag = beginPaneDragFromPointerDown(
      fixture.handle,
      1,
      fixture.state,
      fixture.callbacks,
      downEvent
    )
    // Movement stays below DRAG_THRESHOLD (5px), so dragging has not started.
    window.dispatchEvent(
      createPointerEvent('pointermove', { pointerId, buttons: 1, clientX: 12, clientY: 10 })
    )
    window.dispatchEvent(new Event('blur'))

    const click = createPointerEvent('click', { pointerId, detail: 1 })
    fixture.titleButton.dispatchEvent(click)
    expect(click.defaultPrevented).toBe(false)
    expect(onTitleButtonClick).toHaveBeenCalledTimes(1)
  })

  it('cleans up click suppression on the zero-delay timer after pointercancel', () => {
    vi.useFakeTimers()
    const fixture = createDragFixture()
    restoreFixture = fixture.restore
    const pointerId = 31
    const onTitleButtonClick = vi.fn()
    fixture.titleButton.addEventListener('click', onTitleButtonClick)

    const downEvent = createPointerEvent('pointerdown', {
      pointerId,
      buttons: 1,
      clientX: 10,
      clientY: 10
    })
    Object.defineProperty(downEvent, 'target', { value: fixture.titleButton })

    cleanupDrag = beginPaneDragFromPointerDown(
      fixture.handle,
      1,
      fixture.state,
      fixture.callbacks,
      downEvent
    )
    window.dispatchEvent(
      createPointerEvent('pointermove', { pointerId, buttons: 1, clientX: 24, clientY: 10 })
    )
    window.dispatchEvent(createPointerEvent('pointercancel', { pointerId, buttons: 0 }))
    expect(fixture.root.classList.contains('is-pane-dragging')).toBe(false)
    expect(fixture.drop).not.toHaveBeenCalled()

    vi.runAllTimers()

    const laterClick = createPointerEvent('click', { pointerId, detail: 1 })
    fixture.titleButton.dispatchEvent(laterClick)
    expect(laterClick.defaultPrevented).toBe(false)
    expect(onTitleButtonClick).toHaveBeenCalledTimes(1)
  })

  it('finishes the drag at the primary-release coordinates when primary is released during a chord', () => {
    vi.useFakeTimers()
    const fixture = createDragFixture()
    restoreFixture = fixture.restore
    const pointerId = 33
    const onTitleButtonClick = vi.fn()
    fixture.titleButton.addEventListener('click', onTitleButtonClick)

    const droppedAt: { x: number; y: number }[] = []
    const externalEnd = vi.fn()
    fixture.callbacks.beginExternalPaneDrag = () => ({
      resolve: (clientX, clientY) => ({
        id: `target-${clientX}-${clientY}`,
        rect: new DOMRect(clientX, clientY, 120, 40),
        drop: () => droppedAt.push({ x: clientX, y: clientY })
      }),
      end: externalEnd
    })

    const downEvent = createPointerEvent('pointerdown', {
      pointerId,
      buttons: 1,
      clientX: 10,
      clientY: 10
    })
    Object.defineProperty(downEvent, 'target', { value: fixture.titleButton })

    cleanupDrag = beginPaneDragFromPointerDown(
      fixture.handle,
      1,
      fixture.state,
      fixture.callbacks,
      downEvent
    )
    window.dispatchEvent(
      createPointerEvent('pointermove', { pointerId, buttons: 1, clientX: 24, clientY: 10 })
    )
    expect(fixture.root.classList.contains('is-pane-dragging')).toBe(true)

    // Secondary button pressed while dragging, then moved while holding both buttons.
    window.dispatchEvent(
      createPointerEvent('pointermove', { pointerId, buttons: 3, clientX: 50, clientY: 20 })
    )

    // Releasing primary while secondary remains held emits pointermove with buttons=2, not pointerup.
    window.dispatchEvent(
      createPointerEvent('pointermove', {
        pointerId,
        button: 0,
        buttons: 2,
        clientX: 80,
        clientY: 30
      })
    )

    expect(droppedAt).toEqual([{ x: 80, y: 30 }])
    expect(externalEnd).toHaveBeenCalledTimes(1)
    expect(fixture.root.classList.contains('is-pane-dragging')).toBe(false)
    expect(fixture.state.dragSourcePaneId).toBeNull()
    expect(fixture.state.cleanupActiveDrag).toBeNull()
    expect(fixture.onDragActiveChange).toHaveBeenLastCalledWith(false)
    expect(fixture.releasePointerCapture).toHaveBeenCalledWith(pointerId)

    // Subsequent moves and the final secondary-button pointerup must be ignored.
    window.dispatchEvent(
      createPointerEvent('pointermove', { pointerId, buttons: 2, clientX: 200, clientY: 90 })
    )
    window.dispatchEvent(
      createPointerEvent('pointerup', {
        pointerId,
        button: 2,
        buttons: 0,
        clientX: 200,
        clientY: 90
      })
    )
    expect(droppedAt).toEqual([{ x: 80, y: 30 }])
    expect(externalEnd).toHaveBeenCalledTimes(1)

    // Short-lived click suppression clears on the zero-delay timer when no trailing click fires.
    vi.runAllTimers()
    const laterClick = createPointerEvent('click', { pointerId, detail: 1 })
    fixture.titleButton.dispatchEvent(laterClick)
    expect(laterClick.defaultPrevented).toBe(false)
    expect(onTitleButtonClick).toHaveBeenCalledTimes(1)
  })

  it('cleans up without starting a drag when primary is released during a chord before threshold', () => {
    const fixture = createDragFixture()
    restoreFixture = fixture.restore
    const pointerId = 35
    const onTitleButtonClick = vi.fn()
    fixture.titleButton.addEventListener('click', onTitleButtonClick)

    const downEvent = createPointerEvent('pointerdown', {
      pointerId,
      buttons: 1,
      clientX: 10,
      clientY: 10
    })
    Object.defineProperty(downEvent, 'target', { value: fixture.titleButton })

    cleanupDrag = beginPaneDragFromPointerDown(
      fixture.handle,
      1,
      fixture.state,
      fixture.callbacks,
      downEvent
    )
    // Primary released with secondary still held before dragging ever started.
    window.dispatchEvent(
      createPointerEvent('pointermove', {
        pointerId,
        button: 0,
        buttons: 2,
        clientX: 30,
        clientY: 10
      })
    )

    expect(fixture.root.classList.contains('is-pane-dragging')).toBe(false)
    expect(fixture.state.cleanupActiveDrag).toBeNull()
    expect(fixture.drop).not.toHaveBeenCalled()
    expect(fixture.onDragActiveChange).not.toHaveBeenCalled()

    const click = createPointerEvent('click', { pointerId, detail: 1 })
    fixture.titleButton.dispatchEvent(click)
    expect(click.defaultPrevented).toBe(false)
    expect(onTitleButtonClick).toHaveBeenCalledTimes(1)
  })
})
