import { describe, expect, it } from 'vitest'
import { resolveTerminalShortcutAction } from './terminal-shortcut-policy'

describe('resolveTerminalShortcutAction Shift+Enter IME composition guard', () => {
  const baseEvent = {
    key: 'Enter',
    code: 'Enter',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: true
  }

  it('yields Shift+Enter to the IME on macOS while composing', () => {
    expect(
      resolveTerminalShortcutAction(
        { ...baseEvent, isComposing: true },
        true,
        'false',
        0,
        false,
        undefined,
        undefined,
        () => 1
      )
    ).toBeNull()

    expect(
      resolveTerminalShortcutAction(
        { ...baseEvent, isComposing: false, keyCode: 229 },
        true,
        'false',
        0,
        false,
        undefined,
        undefined,
        () => 1
      )
    ).toBeNull()
  })

  it('keeps Shift+Enter newline encoding on macOS outside composition', () => {
    expect(
      resolveTerminalShortcutAction(
        { ...baseEvent, isComposing: false },
        true,
        'false',
        0,
        false,
        undefined,
        undefined,
        () => 1
      )
    ).toEqual({
      type: 'sendInput',
      data: '\x1b[13;2u'
    })
  })

  it('preserves Windows composing Shift+Enter deferred chord handling', () => {
    expect(
      resolveTerminalShortcutAction(
        { ...baseEvent, isComposing: true, keyCode: 229 },
        false,
        'false',
        0,
        true,
        undefined,
        undefined,
        () => 1
      )
    ).toEqual({
      type: 'sendInput',
      data: '\x1b[13;2u'
    })
  })
})
