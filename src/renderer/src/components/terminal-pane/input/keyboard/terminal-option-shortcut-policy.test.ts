import { describe, expect, it } from 'vitest'
import {
  KITTY_DISAMBIGUATE_ESCAPE_CODES,
  KITTY_REPORT_ALTERNATE_KEYS,
  KITTY_REPORT_EVENT_TYPES
} from '../../../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-flags'
import {
  resolveTerminalOptionShortcutAction,
  type MacOptionAsAlt
} from './terminal-option-shortcut-policy'

function resolveOptionKey(
  eventOverrides: Partial<Parameters<typeof resolveTerminalOptionShortcutAction>[0]>,
  options: {
    macOptionAsAlt: MacOptionAsAlt
    optionKeyLocations?: 0 | 1 | 2 | 3
    kittyFlags?: number
    layoutCharacterForCode?: (code: string, shifted: boolean) => string | undefined
  }
) {
  return resolveTerminalOptionShortcutAction(
    {
      key: 'Dead',
      code: 'Backquote',
      metaKey: false,
      ctrlKey: false,
      altKey: true,
      shiftKey: false,
      keyCode: 229,
      ...eventOverrides
    },
    {
      isMac: true,
      macOptionAsAlt: options.macOptionAsAlt,
      optionKeyLocations: options.optionKeyLocations ?? 1,
      getKittyKeyboardFlags: () => options.kittyFlags ?? 0,
      layoutCharacterForCode: options.layoutCharacterForCode
    }
  )
}

describe('resolveTerminalOptionShortcutAction dead-key handling (#11540)', () => {
  it('sends legacy Meta chords for unshifted macOS Option dead keys when macOptionAsAlt is true', () => {
    expect(resolveOptionKey({}, { macOptionAsAlt: 'true', kittyFlags: 0 })).toEqual({
      type: 'sendInput',
      data: '\x1b`'
    })
    expect(resolveOptionKey({ code: 'KeyE' }, { macOptionAsAlt: 'true', kittyFlags: 0 })).toEqual({
      type: 'sendInput',
      data: '\x1be'
    })
    expect(
      resolveOptionKey({ key: 'å', code: 'KeyA', keyCode: 65 }, { macOptionAsAlt: 'true' })
    ).toBeNull()
    expect(resolveOptionKey({ shiftKey: true }, { macOptionAsAlt: 'true' })).toBeNull()
  })

  it('encodes macOS Option dead keys under Kitty disambiguation and honors layout mapping', () => {
    const kittyFlags = KITTY_DISAMBIGUATE_ESCAPE_CODES | KITTY_REPORT_EVENT_TYPES
    expect(resolveOptionKey({}, { macOptionAsAlt: 'true', kittyFlags })).toEqual({
      type: 'sendInput',
      data: '\x1b[96;3u',
      optionKittyRelease: { flags: kittyFlags }
    })
    expect(resolveOptionKey({ code: 'KeyE' }, { macOptionAsAlt: 'true', kittyFlags })).toEqual({
      type: 'sendInput',
      data: '\x1b[101;3u',
      optionKittyRelease: { flags: kittyFlags }
    })
    expect(
      resolveOptionKey(
        {},
        {
          macOptionAsAlt: 'true',
          kittyFlags,
          layoutCharacterForCode: (code) => (code === 'Backquote' ? '^' : undefined)
        }
      )
    ).toEqual({
      type: 'sendInput',
      data: '\x1b[94;3u',
      optionKittyRelease: { flags: kittyFlags }
    })
    expect(
      resolveOptionKey({}, { macOptionAsAlt: 'true', kittyFlags: KITTY_REPORT_ALTERNATE_KEYS })
    ).toEqual({
      type: 'sendInput',
      data: '\x1b`'
    })
  })

  it('preserves native dead-key tracking when macOptionAsAlt is false', () => {
    expect(resolveOptionKey({}, { macOptionAsAlt: 'false', kittyFlags: 0 })).toBeNull()
    expect(
      resolveOptionKey({}, { macOptionAsAlt: 'false', kittyFlags: KITTY_REPORT_EVENT_TYPES })
    ).toEqual({ type: 'trackNativeOptionDeadKey' })
  })

  it('handles configured side dead keys while leaving the opposite Option native', () => {
    expect(
      resolveOptionKey({}, { macOptionAsAlt: 'left', optionKeyLocations: 1, kittyFlags: 0 })
    ).toEqual({ type: 'sendInput', data: '\x1b`' })
    expect(
      resolveOptionKey(
        {},
        {
          macOptionAsAlt: 'left',
          optionKeyLocations: 1,
          kittyFlags: KITTY_REPORT_EVENT_TYPES
        }
      )
    ).toEqual({ type: 'sendInput', data: '\x1b`', consumeOptionKeyUp: true })
    expect(
      resolveOptionKey({}, { macOptionAsAlt: 'left', optionKeyLocations: 2, kittyFlags: 0 })
    ).toBeNull()
    expect(
      resolveOptionKey(
        {},
        {
          macOptionAsAlt: 'left',
          optionKeyLocations: 2,
          kittyFlags: KITTY_REPORT_EVENT_TYPES
        }
      )
    ).toEqual({ type: 'trackNativeOptionDeadKey' })
  })

  it('leaves composing dead keys to the IME only when macOptionAsAlt is true', () => {
    const resolveComposing = (macOptionAsAlt: MacOptionAsAlt) =>
      resolveOptionKey(
        { isComposing: true },
        { macOptionAsAlt, kittyFlags: KITTY_REPORT_EVENT_TYPES }
      )
    expect(resolveComposing('true')).toBeNull()
    expect(resolveComposing('left')).toEqual({
      type: 'sendInput',
      data: '\x1b`',
      consumeOptionKeyUp: true
    })
    expect(resolveComposing('right')).toEqual({ type: 'trackNativeOptionDeadKey' })
    expect(resolveComposing('false')).toEqual({ type: 'trackNativeOptionDeadKey' })
  })
})
