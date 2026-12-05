// @vitest-environment happy-dom
// Every release, recovery and contact lift ends only the hold of the press it belongs to, through
// the stop that press passed in: never a newer press's hold, on the same control or another, and
// a key with no hold of its own passes none (item 3659, G15d and the same-control matrix).
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { GestureResponderEvent } from 'react-native'
import { createTerminalAccessoryRepeatController } from '../../key-input/terminal-accessory-repeat'
import { useKeyboardButtonPresses } from './use-keyboard-button-presses'
import { useKeyboardHoldRelease } from './use-keyboard-hold-release'

type Hooks = {
  presses: ReturnType<typeof useKeyboardButtonPresses>
  hold: ReturnType<typeof useKeyboardHoldRelease>
}
const cleanups: (() => void)[] = []
beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
  vi.useRealTimers()
})

function mount(): Hooks & { key: HTMLButtonElement } {
  const hooks: Partial<Hooks> = {}
  function Harness() {
    hooks.presses = useKeyboardButtonPresses()
    hooks.hold = useKeyboardHoldRelease(hooks.presses, () => {})
    return null
  }
  const container = document.createElement('div')
  const key = document.createElement('button')
  document.body.append(container, key)
  const root = createRoot(container)
  act(() => root.render(createElement(Harness)))
  cleanups.push(() => {
    act(() => root.unmount())
    container.remove()
    key.remove()
  })
  return { presses: hooks.presses!, hold: hooks.hold!, key }
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only type, currentTarget and nativeEvent.
const event = (fields: object) => fields as GestureResponderEvent
const keydown = (target: Element) =>
  event({
    type: 'keydown',
    currentTarget: target,
    nativeEvent: new KeyboardEvent('keydown', { key: 'Enter' })
  })
const mousedown = (target: Element) =>
  event({ type: 'mousedown', currentTarget: target, nativeEvent: { type: 'mousedown' } })

/** Real repeats on one shared controller, each start counting its own sends. */
function repeats() {
  const controller = createTerminalAccessoryRepeatController<string>()
  const sends = new Map<string, number>()
  const start = (name: string) =>
    controller.start(name, async (input) => {
      sends.set(input, (sends.get(input) ?? 0) + 1)
      return true
    })
  const over = async (name: string, ms: number) => {
    const before = sends.get(name) ?? 0
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
    return (sends.get(name) ?? 0) - before
  }
  return { start, over }
}

it('G15d: a reset keyup ending a press with no recorded contact leaves a newer hold running', async () => {
  const { hold, key } = mount()
  const repeat = repeats()
  // A: a press whose contact couldn't be read, holding.
  let stopA = () => {}
  hold.pressIn(
    'a',
    event({ type: 'mousedown', nativeEvent: {} }),
    () => {},
    () => stopA()
  )
  stopA = repeat.start('a')
  // react-native-web's keyup listener, left on `key` by an earlier keyboard press of A.
  const listener = (keyup: Event) => hold.end('a', keyup)
  key.addEventListener('keyup', listener)
  cleanups.push(() => key.removeEventListener('keyup', listener))
  // K: a keyboard press on that key, then B: a newer hold.
  act(() => key.focus())
  hold.pressIn('k', keydown(key), () => {})
  repeat.start('b')
  // The window blurs: K is recovered, and its reset keyup reaches A's release.
  act(() => {
    window.dispatchEvent(new Event('blur'))
  })
  expect(await repeat.over('b', 500)).toBeGreaterThan(5)
})

it("an older touch press's release on the same control leaves its newer keyboard hold", async () => {
  const { hold, key } = mount()
  const repeat = repeats()
  let stopTouch = () => {}
  hold.pressIn(
    'a',
    mousedown(key),
    () => {},
    () => stopTouch()
  )
  stopTouch = repeat.start('touch')
  let stopKeys = () => {}
  act(() => key.focus())
  hold.pressIn(
    'a',
    keydown(key),
    () => {},
    () => stopKeys()
  )
  stopKeys = repeat.start('keys')
  act(() => hold.end('a', event({ type: 'mouseup', nativeEvent: {} })))
  expect(await repeat.over('keys', 500)).toBeGreaterThan(5)
  act(() => hold.end('a', new KeyboardEvent('keyup', { key: 'Enter' })))
  expect(await repeat.over('keys', 500)).toBe(0)
})

it("an older keyboard press's late keyup on the same control waits for the newer touch's lift", async () => {
  const { hold, key } = mount()
  const repeat = repeats()
  let stopKeys = () => {}
  act(() => key.focus())
  hold.pressIn(
    'a',
    keydown(key),
    () => {},
    () => stopKeys()
  )
  stopKeys = repeat.start('keys')
  // A touch takes the control over; the keyboard press it replaced ends with its own hold.
  let stopTouch = () => {}
  hold.pressIn(
    'a',
    mousedown(key),
    () => {},
    () => stopTouch()
  )
  expect(await repeat.over('keys', 500)).toBe(0)
  stopTouch = repeat.start('touch')
  act(() => hold.end('a', new KeyboardEvent('keyup', { key: 'Enter' })))
  expect(await repeat.over('touch', 500)).toBeGreaterThan(5)
  act(() => {
    document.dispatchEvent(new MouseEvent('mouseup'))
  })
  expect(await repeat.over('touch', 500)).toBe(0)
})

it("a press's stop before its hold starts, and a key with no hold, end nothing else", async () => {
  const { hold, presses, key } = mount()
  const repeat = repeats()
  repeat.start('other')
  // A touch tap that never held: its release has no hold to end.
  hold.pressIn(
    'a',
    mousedown(key),
    () => {},
    () => {}
  )
  act(() => hold.end('a', event({ type: 'mouseup', nativeEvent: {} })))
  // A once key from the keyboard passes no stop; losing or releasing it clears only its press.
  act(() => key.focus())
  hold.pressIn('once', keydown(key), () => {})
  presses.start('once')
  act(() => hold.drop('once'))
  expect(presses.isActive('once')).toBe(false)
  act(() => hold.end('once', new KeyboardEvent('keyup', { key: 'Enter' })))
  hold.pressIn('once', mousedown(key), () => {})
  act(() => hold.end('once', event({ type: 'mouseup', nativeEvent: {} })))
  expect(await repeat.over('other', 500)).toBeGreaterThan(5)
})

it('retiring a token ends its own holds and lift watches, and no other token', async () => {
  const { hold, key } = mount()
  const repeat = repeats()
  let stopA = () => {}
  hold.pressIn(
    'a',
    mousedown(key),
    () => {},
    () => stopA()
  )
  stopA = repeat.start('a')
  act(() => hold.end('a', new KeyboardEvent('keyup', { key: 'Enter' })))
  expect(await repeat.over('a', 300)).toBeGreaterThan(3)
  act(() => hold.retire('a'))
  expect(await repeat.over('a', 300)).toBe(0)
  const stopB = repeat.start('b')
  act(() => hold.retire('a'))
  expect(await repeat.over('b', 300)).toBeGreaterThan(3)
  stopB()
})
