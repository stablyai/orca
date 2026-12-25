// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { attachDragPointerWindowListeners } from './drag-pointer-listeners'

let session: ReturnType<typeof press> | null
let calls: string[]
let detach: () => void

const press = () => ({
  pointerId: 1,
  pointerType: 'mouse',
  aliasedPointerId: null,
  ignoredPenPointerIds: new Set<number>(),
  promoted: true
})
const send = (type: string, clientX: number, buttons: number): boolean =>
  window.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX, buttons }))
const preview = (event: PointerEvent): number => calls.push(`preview ${event.clientX}`)

beforeEach(() => {
  vi.useFakeTimers()
  session = press()
  calls = []
  window.addEventListener('pointermove', preview)
  detach = attachDragPointerWindowListeners({
    getSession: () => session,
    onMove: (_session, event) => calls.push(`move ${event.clientX}`),
    onEnd: (commit, event) => {
      calls.push(`${commit ? 'drop' : 'cancel'} ${event.clientX}`)
      session = null
    },
    onCancel: () => {
      calls.push('cancel')
      session = null
    },
    onWait: () => calls.push('wait')
  })
  send('pointermove', 10, 1)
  calls.length = 0
})

afterEach(() => {
  detach()
  window.removeEventListener('pointermove', preview)
  vi.useRealTimers()
})

it('stands still on moves without a button and drops where the release is', () => {
  send('lostpointercapture', 20, 0)
  send('pointermove', 20, 0)
  send('pointermove', 30, 0)
  vi.advanceTimersByTime(99)
  expect(calls).toEqual(['wait'])
  send('pointerup', 40, 0)
  vi.runAllTimers()
  expect(calls).toEqual(['wait', 'move 40', 'drop 40'])
})

it('goes on when the button is back, and cancels once when the release is lost', () => {
  send('pointermove', 20, 0)
  send('pointermove', 30, 1)
  vi.runAllTimers()
  expect(calls).toEqual(['wait', 'preview 30', 'move 30'])
  send('pointermove', 40, 0)
  vi.runAllTimers()
  expect(calls.slice(3)).toEqual(['wait', 'cancel'])
})

it.each([
  ['Escape', () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })), 'cancel'],
  ['blur', () => window.dispatchEvent(new Event('blur')), 'cancel'],
  ['pointercancel', () => send('pointercancel', 50, 0), 'cancel 50'],
  ['a new press', () => send('pointerdown', 50, 1), 'cancel']
])('%s ends the wait at once, and leaves the next drag alone', (_name, interrupt, ended) => {
  send('pointermove', 20, 0)
  interrupt()
  expect(calls).toEqual(['wait', ended])
  session = press()
  vi.runAllTimers()
  expect(calls).toEqual(['wait', ended])
})
