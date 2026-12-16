// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { createElement, useRef } from 'react'
import { afterEach, expect, it } from 'vitest'
import {
  activateRemoteBrowserTouchKeyboard,
  createRemoteBrowserTouchTapTracker,
  focusRemoteBrowserOnPointerDown,
  useRemoteBrowserTouchTapTracker
} from './remote-browser-touch-keyboard-activation'

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
})

function mountElements(): { image: HTMLImageElement; proxy: HTMLTextAreaElement } {
  const image = document.createElement('img')
  image.tabIndex = 0
  const proxy = document.createElement('textarea')
  proxy.tabIndex = -1
  document.body.append(image, proxy)
  return { image, proxy }
}

it('defers touch focus until tap pointerup and blurs then refocuses when already active', () => {
  const { image, proxy } = mountElements()
  const tracker = createRemoteBrowserTouchTapTracker()
  const events: string[] = []
  proxy.addEventListener('blur', () => events.push('blur'))
  proxy.addEventListener('focus', () => events.push('focus'))

  const firstDown = {
    pointerId: 1,
    pointerType: 'touch',
    clientX: 40,
    clientY: 80,
    isPrimary: true
  }
  focusRemoteBrowserOnPointerDown(firstDown.pointerType, proxy, image)
  tracker.onPointerDown(firstDown, 'left')
  expect(document.activeElement).not.toBe(proxy)

  expect(tracker.onPointerUp({ ...firstDown, clientX: 44, clientY: 83 })).toBe(true)
  activateRemoteBrowserTouchKeyboard(proxy, image)
  expect(document.activeElement).toBe(proxy)
  expect(events).toEqual(['focus'])

  // Second tap after Android soft keyboard was dismissed while proxy remained activeElement.
  events.length = 0
  const secondDown = {
    pointerId: 2,
    pointerType: 'touch',
    clientX: 40,
    clientY: 80,
    isPrimary: true
  }
  focusRemoteBrowserOnPointerDown(secondDown.pointerType, proxy, image)
  tracker.onPointerDown(secondDown, 'left')
  expect(tracker.onPointerUp(secondDown)).toBe(true)
  activateRemoteBrowserTouchKeyboard(proxy, image)
  expect(document.activeElement).toBe(proxy)
  expect(events).toEqual(['blur', 'focus'])
})

it('does not activate the touch keyboard after a drag, out-and-back drag, leave, or multi-touch', () => {
  const tracker = createRemoteBrowserTouchTapTracker()

  // Out-and-back drag exceeds slop during move even though up lands near down.
  tracker.onPointerDown(
    { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 100, isPrimary: true },
    'left'
  )
  tracker.onPointerMove({ pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 140 })
  expect(
    tracker.onPointerUp({ pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 101 })
  ).toBe(false)

  // Multi-touch cancels tap activation for both pointers.
  tracker.onPointerDown(
    { pointerId: 2, pointerType: 'touch', clientX: 50, clientY: 50, isPrimary: true },
    'left'
  )
  tracker.onPointerDown(
    { pointerId: 3, pointerType: 'touch', clientX: 90, clientY: 50, isPrimary: false },
    'left'
  )
  expect(
    tracker.onPointerUp({ pointerId: 2, pointerType: 'touch', clientX: 50, clientY: 50 })
  ).toBe(false)
  expect(
    tracker.onPointerUp({ pointerId: 3, pointerType: 'touch', clientX: 90, clientY: 50 })
  ).toBe(false)

  // Overlapping primary pointers of different types (touch + pen) cancel tap activation.
  tracker.onPointerDown(
    { pointerId: 5, pointerType: 'touch', clientX: 60, clientY: 60, isPrimary: true },
    'left'
  )
  tracker.onPointerDown(
    { pointerId: 6, pointerType: 'pen', clientX: 80, clientY: 60, isPrimary: true },
    'left'
  )
  expect(
    tracker.onPointerUp({ pointerId: 5, pointerType: 'touch', clientX: 60, clientY: 60 })
  ).toBe(false)
  expect(tracker.onPointerUp({ pointerId: 6, pointerType: 'pen', clientX: 80, clientY: 60 })).toBe(
    false
  )

  // Gutter contact cancels a pending frame tap.
  tracker.onPointerDown(
    { pointerId: 7, pointerType: 'touch', clientX: 30, clientY: 30, isPrimary: true },
    'left'
  )
  tracker.onOutsidePointerDown({ pointerId: 8, pointerType: 'touch', isPrimary: false })
  expect(
    tracker.onPointerUp({ pointerId: 7, pointerType: 'touch', clientX: 30, clientY: 30 })
  ).toBe(false)
  tracker.onPointerCancel({ pointerId: 8, pointerType: 'touch', isPrimary: false })

  // Pointer leave (e.g. pointercancel) cancels pending tap.
  tracker.onPointerDown(
    { pointerId: 4, pointerType: 'touch', clientX: 20, clientY: 20, isPrimary: true },
    'left'
  )
  tracker.onPointerLeave({ pointerId: 4, pointerType: 'touch' })
  expect(
    tracker.onPointerUp({ pointerId: 4, pointerType: 'touch', clientX: 20, clientY: 20 })
  ).toBe(false)
})

it('commits an active composition on touch pointerdown and keeps immediate mouse pointerdown focus', () => {
  const { image, proxy } = mountElements()
  const events: string[] = []
  proxy.addEventListener('blur', () => events.push('blur'))
  proxy.addEventListener('focus', () => events.push('focus'))

  proxy.focus()
  proxy.dataset.composing = ''
  events.length = 0

  focusRemoteBrowserOnPointerDown('touch', proxy, image)
  expect(events).toEqual(['blur'])
  expect(document.activeElement).not.toBe(proxy)

  delete proxy.dataset.composing
  events.length = 0
  focusRemoteBrowserOnPointerDown('mouse', proxy, image)
  expect(events).toEqual(['focus'])
  expect(document.activeElement).toBe(proxy)
})

function dispatchPointer(
  target: EventTarget,
  type: 'pointerdown' | 'pointerup' | 'pointercancel',
  init: {
    pointerId: number
    pointerType: string
    clientX?: number
    clientY?: number
    isPrimary?: boolean
  }
): void {
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      clientX: 40,
      clientY: 40,
      ...init
    })
  )
}

it('tracks viewport gutter contacts across pointerdown/up/cancel so gutter-first multi-touch never activates and post-release taps recover', () => {
  const tapResults: boolean[] = []

  function ViewportHarness() {
    const viewportRef = useRef<HTMLDivElement | null>(null)
    const imageRef = useRef<HTMLImageElement | null>(null)
    const tracker = useRemoteBrowserTouchTapTracker(viewportRef, imageRef)
    return createElement(
      'div',
      { ref: viewportRef, 'data-testid': 'viewport' },
      createElement('img', {
        ref: imageRef,
        'data-testid': 'frame',
        onPointerDown: (event: React.PointerEvent<HTMLImageElement>) =>
          tracker.onPointerDown(event, 'left'),
        onPointerMove: (event: React.PointerEvent<HTMLImageElement>) => {
          tracker.handleMoveEvent(event)
        },
        onPointerLeave: (event: React.PointerEvent<HTMLImageElement>) => {
          tracker.handleMoveEvent(event)
        },
        onPointerCancel: (event: React.PointerEvent<HTMLImageElement>) => {
          tracker.handleMoveEvent(event)
        },
        onPointerUp: (event: React.PointerEvent<HTMLImageElement>) => {
          tapResults.push(tracker.onPointerUp(event))
        }
      })
    )
  }

  const view = render(createElement(ViewportHarness))
  const viewport = view.getByTestId('viewport')
  const frame = view.getByTestId('frame')

  // Gutter-first, then frame-second (both same-type and cross-type) must not activate.
  dispatchPointer(viewport, 'pointerdown', { pointerId: 1, pointerType: 'touch', isPrimary: true })
  dispatchPointer(frame, 'pointerdown', { pointerId: 2, pointerType: 'touch', isPrimary: false })
  dispatchPointer(frame, 'pointerup', { pointerId: 2, pointerType: 'touch', isPrimary: false })
  dispatchPointer(frame, 'pointerdown', { pointerId: 3, pointerType: 'pen', isPrimary: true })
  dispatchPointer(frame, 'pointerup', { pointerId: 3, pointerType: 'pen', isPrimary: true })
  expect(tapResults).toEqual([false, false])

  // Releasing the gutter contact (even outside the viewport) clears it so a subsequent cross-type tap succeeds.
  dispatchPointer(document.body, 'pointerup', {
    pointerId: 1,
    pointerType: 'touch',
    isPrimary: true
  })
  dispatchPointer(frame, 'pointerdown', { pointerId: 4, pointerType: 'pen', isPrimary: true })
  dispatchPointer(frame, 'pointerup', { pointerId: 4, pointerType: 'pen', isPrimary: true })
  expect(tapResults).toEqual([false, false, true])

  // Gutter pointercancel cleans up the tracked contact so a subsequent cross-type tap succeeds.
  dispatchPointer(viewport, 'pointerdown', { pointerId: 5, pointerType: 'touch', isPrimary: true })
  dispatchPointer(viewport, 'pointercancel', {
    pointerId: 5,
    pointerType: 'touch',
    isPrimary: true
  })
  dispatchPointer(frame, 'pointerdown', { pointerId: 6, pointerType: 'pen', isPrimary: true })
  dispatchPointer(frame, 'pointerup', { pointerId: 6, pointerType: 'pen', isPrimary: true })
  expect(tapResults).toEqual([false, false, true, true])

  // Frame-first, then gutter-second cancels the pending tap and keeps blocking until gutter releases.
  dispatchPointer(frame, 'pointerdown', { pointerId: 7, pointerType: 'touch', isPrimary: true })
  dispatchPointer(viewport, 'pointerdown', { pointerId: 8, pointerType: 'touch', isPrimary: false })
  dispatchPointer(frame, 'pointerup', { pointerId: 7, pointerType: 'touch', isPrimary: true })
  dispatchPointer(frame, 'pointerdown', { pointerId: 9, pointerType: 'pen', isPrimary: true })
  dispatchPointer(frame, 'pointerup', { pointerId: 9, pointerType: 'pen', isPrimary: true })
  expect(tapResults).toEqual([false, false, true, true, false, false])

  dispatchPointer(viewport, 'pointerup', { pointerId: 8, pointerType: 'touch', isPrimary: false })
  dispatchPointer(frame, 'pointerdown', { pointerId: 10, pointerType: 'pen', isPrimary: true })
  dispatchPointer(frame, 'pointerup', { pointerId: 10, pointerType: 'pen', isPrimary: true })
  expect(tapResults).toEqual([false, false, true, true, false, false, true])

  // A non-primary touch landing on the frame (e.g. primary touch held outside the viewport) never activates.
  dispatchPointer(frame, 'pointerdown', { pointerId: 11, pointerType: 'touch', isPrimary: false })
  dispatchPointer(frame, 'pointerup', { pointerId: 11, pointerType: 'touch', isPrimary: false })
  expect(tapResults).toEqual([false, false, true, true, false, false, true, false])
})
