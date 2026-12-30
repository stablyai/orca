import type { OptionKeyLocationState } from '../../../../lib/keyboard-layout/option-key-location-state'
import {
  KITTY_DISAMBIGUATE_ESCAPE_CODES,
  KITTY_REPORT_EVENT_TYPES,
  kittyReportsAllKeysAsEscapeCodes
} from '../../../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-flags'
import {
  encodeTerminalOptionKittyEvent,
  optionKittyPrimaryCharacterFallback,
  pc101CharacterForCode
} from './terminal-kitty-csi-u-encoding'
import type { TerminalOptionKittyRelease } from './terminal-option-kitty-release'

export type MacOptionAsAlt = 'true' | 'false' | 'left' | 'right'

type TerminalOptionShortcutEvent = {
  key: string
  code?: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  repeat?: boolean
  isComposing?: boolean
  keyCode?: number
  getModifierState?: (key: string) => boolean
}

export type TerminalOptionShortcutAction =
  | {
      type: 'sendInput'
      data: string
      optionKittyRelease?: TerminalOptionKittyRelease
      consumeOptionKeyUp?: boolean
    }
  | { type: 'trackNativeOptionDeadKey' }

type TerminalOptionShortcutContext = {
  isMac: boolean
  macOptionAsAlt: MacOptionAsAlt
  optionKeyLocations: OptionKeyLocationState
  getKittyKeyboardFlags: () => number
  layoutCharacterForCode?: (code: string, shifted: boolean) => string | undefined
}

function createRelease(flags: number): TerminalOptionKittyRelease | undefined {
  return (flags & KITTY_REPORT_EVENT_TYPES) === 0 ? undefined : { flags }
}

// Compose-side text must survive kitty negotiation; Alt-configured sides still send chords.
function isLayoutComposedCharacter(
  key: string,
  characterWithoutOption: string | undefined
): boolean {
  const chars = Array.from(key)
  if (chars.length !== 1) {
    return false
  }
  const codePoint = chars[0].codePointAt(0)
  return (
    codePoint !== undefined &&
    codePoint > 0x20 &&
    !(codePoint >= 0x7f && codePoint <= 0x9f) &&
    (characterWithoutOption === undefined ||
      key.toLowerCase() !== characterWithoutOption.toLowerCase())
  )
}

// US/ABC Option layer keeps readline word motion when Option is not Meta (#696).
const READLINE_OPTION_WORD_KEYS = new Map([
  ['KeyB', { optionCharacter: '∫', data: '\x1bb' }],
  ['KeyF', { optionCharacter: 'ƒ', data: '\x1bf' }],
  ['KeyD', { optionCharacter: '∂', data: '\x1bd' }]
])

function isImeOwnedKey(event: TerminalOptionShortcutEvent): boolean {
  return (
    event.isComposing === true ||
    event.keyCode === 229 ||
    event.key === 'Dead' ||
    event.key === 'Process' ||
    event.key === 'Unidentified'
  )
}

export function kittyEncodesModifiedTextKeys(flags: number): boolean {
  return (
    kittyReportsAllKeysAsEscapeCodes(flags) ||
    (flags & (KITTY_DISAMBIGUATE_ESCAPE_CODES | KITTY_REPORT_EVENT_TYPES)) !== 0
  )
}

export function resolveTerminalOptionShortcutAction(
  event: TerminalOptionShortcutEvent,
  context: TerminalOptionShortcutContext
): TerminalOptionShortcutAction | null {
  if (!context.isMac || event.metaKey || event.ctrlKey || !event.altKey) {
    return null
  }
  const isLeftOption = (context.optionKeyLocations & 1) !== 0
  const isRightOption = (context.optionKeyLocations & 2) !== 0
  const shouldActAsMeta =
    context.macOptionAsAlt === 'true' ||
    (context.macOptionAsAlt === 'left' && isLeftOption) ||
    (context.macOptionAsAlt === 'right' && isRightOption)
  const canSendComposedText =
    context.macOptionAsAlt === 'false' ||
    (context.macOptionAsAlt === 'left' && !isLeftOption && isRightOption) ||
    (context.macOptionAsAlt === 'right' && isLeftOption && !isRightOption)
  // Why: with Option fully set to Alt, xterm already sends dead letter keys but drops dead symbols.
  const leavesDeadKeyToXterm =
    context.macOptionAsAlt === 'true' &&
    (event.isComposing === true || event.code?.startsWith('Key') === true)
  const metaOwnsDeadKey =
    event.key === 'Dead' && shouldActAsMeta && !event.shiftKey && !leavesDeadKeyToXterm
  const flags = context.getKittyKeyboardFlags()
  if (event.key === 'Dead' && context.macOptionAsAlt !== 'true' && !metaOwnsDeadKey) {
    return (flags & KITTY_REPORT_EVENT_TYPES) === 0 ? null : { type: 'trackNativeOptionDeadKey' }
  }
  if (isImeOwnedKey(event) && !metaOwnsDeadKey) {
    return null
  }

  if (context.macOptionAsAlt === 'true' && flags === 0 && !metaOwnsDeadKey) {
    return null
  }
  if (
    (event.key !== 'Dead' || context.macOptionAsAlt === 'true') &&
    kittyEncodesModifiedTextKeys(flags)
  ) {
    const isNumpad = event.code?.startsWith('Numpad') === true
    const primaryCharacterFallback = optionKittyPrimaryCharacterFallback(event)
    const baseCharacter =
      (event.code ? context.layoutCharacterForCode?.(event.code, false) : undefined) ??
      pc101CharacterForCode(event.code)
    const characterWithoutOption = event.code
      ? (context.layoutCharacterForCode?.(event.code, event.shiftKey) ??
        (!event.shiftKey
          ? baseCharacter
          : event.code.startsWith('Key')
            ? baseCharacter?.toUpperCase()
            : undefined))
      : undefined
    if (
      !kittyReportsAllKeysAsEscapeCodes(flags) &&
      canSendComposedText &&
      !isNumpad &&
      isLayoutComposedCharacter(event.key, characterWithoutOption)
    ) {
      return { type: 'sendInput', data: event.key, optionKittyRelease: createRelease(flags) }
    }

    if (baseCharacter || isNumpad || primaryCharacterFallback) {
      const data = encodeTerminalOptionKittyEvent(event, {
        flags,
        type: event.repeat === true ? 'repeat' : 'press',
        layoutCharacterForCode: context.layoutCharacterForCode,
        primaryCharacterFallback,
        associatedText:
          kittyReportsAllKeysAsEscapeCodes(flags) && canSendComposedText ? event.key : undefined
      })
      if (data) {
        return { type: 'sendInput', data, optionKittyRelease: createRelease(flags) }
      }
    }
  }

  if (!event.shiftKey) {
    const character =
      (event.code ? context.layoutCharacterForCode?.(event.code, false) : undefined) ??
      pc101CharacterForCode(event.code)
    if (shouldActAsMeta && character) {
      return {
        type: 'sendInput',
        data: `\x1b${character}`,
        ...(metaOwnsDeadKey && (flags & KITTY_REPORT_EVENT_TYPES) !== 0
          ? { consumeOptionKeyUp: true }
          : {})
      }
    }
    const wordKey = event.code ? READLINE_OPTION_WORD_KEYS.get(event.code) : undefined
    // Non-US Option characters (Croatian-PC `[` `{` `“`) are text.
    if (
      !shouldActAsMeta &&
      wordKey &&
      (event.key === wordKey.optionCharacter || !isLayoutComposedCharacter(event.key, character))
    ) {
      return { type: 'sendInput', data: wordKey.data }
    }
  }
  if (
    event.key === 'Dead' &&
    context.macOptionAsAlt !== 'true' &&
    (flags & KITTY_REPORT_EVENT_TYPES) !== 0
  ) {
    return { type: 'trackNativeOptionDeadKey' }
  }
  return null
}
