// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import {
  activateRemoteBrowserTouchKeyboard,
  createRemoteBrowserTouchTapTracker,
  focusRemoteBrowserOnPointerDown
} from './remote-browser-touch-keyboard-activation'

afterEach(() => {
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
  tracker.cancelTap()
  expect(
    tracker.onPointerUp({ pointerId: 7, pointerType: 'touch', clientX: 30, clientY: 30 })
  ).toBe(false)

  // Pointer leave (e.g. pointercancel) cancels pending tap.
  tracker.onPointerDown(
    { pointerId: 4, pointerType: 'touch', clientX: 20, clientY: 20, isPrimary: true },
    'left'
  )
  tracker.onPointerLeave({ pointerId: 4, pointerType: 'touch', clientX: 20, clientY: 20 })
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
