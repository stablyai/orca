import { describe, expect, it } from 'vitest'
import { isCtrlCKeyEvent } from './agent-interrupt-key-event'
import { shouldHandleTerminalInterruptKeyboardEvent } from './xterm-bypass-policy'

const ctrlKeydown = {
  type: 'keydown',
  repeat: false,
  ctrlKey: true,
  metaKey: false,
  altKey: false,
  shiftKey: false
}

describe('isCtrlCKeyEvent', () => {
  it.each([
    { layout: 'Cyrillic', key: 'с', code: 'KeyC', expected: true },
    { layout: 'Latin', key: 'c', code: 'KeyC', expected: true },
    { layout: 'Dvorak', key: 'c', code: 'KeyI', expected: true },
    { layout: 'Dvorak', key: 'j', code: 'KeyC', expected: false },
    { layout: 'Korean', key: 'ㅊ', code: 'KeyC', expected: true }
  ])('agrees with the interrupt byte rule for $layout $key at $code', ({ key, code, expected }) => {
    const event = { ...ctrlKeydown, key, code }
    expect(isCtrlCKeyEvent(event)).toBe(expected)
    expect(
      shouldHandleTerminalInterruptKeyboardEvent(event, { isMac: false, hasSelection: false })
    ).toBe(expected)
  })

  it('rejects autorepeat and extra modifiers', () => {
    const event = { ...ctrlKeydown, key: 'c', code: 'KeyC' }
    expect(isCtrlCKeyEvent({ ...event, repeat: true })).toBe(false)
    expect(isCtrlCKeyEvent({ ...event, metaKey: true })).toBe(false)
    expect(isCtrlCKeyEvent({ ...event, altKey: true })).toBe(false)
    expect(isCtrlCKeyEvent({ ...event, key: 'C', shiftKey: true })).toBe(false)
    expect(isCtrlCKeyEvent({ ...event, ctrlKey: false })).toBe(false)
  })
})
