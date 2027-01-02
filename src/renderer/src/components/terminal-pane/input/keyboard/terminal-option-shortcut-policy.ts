import type { OptionKeyLocationState } from '../../../../lib/keyboard-layout/option-key-location-state'
import {
  KITTY_DISAMBIGUATE_ESCAPE_CODES,
  KITTY_REPORT_EVENT_TYPES,
  kittyReportsAllKeysAsEscapeCodes
} from '#shared/terminal/protocol/input-modes/terminal-kitty-keyboard-flags'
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

type TerminalOptionInput = {
  type: 'sendInput'
  data: string
  optionKittyRelease?: TerminalOptionKittyRelease
  consumeOptionKeyUp?: boolean
}

type TerminalOptionShortcutAction = TerminalOptionInput | { type: 'trackNativeOptionDeadKey' }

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

/** What the held Option key does under the setting. Neither when a one-sided setting cannot tell which key is held. */
type OptionRole = { actsAsAlt: boolean; composesText: boolean }

function resolveOptionRole(setting: MacOptionAsAlt, held: OptionKeyLocationState): OptionRole {
  if (setting === 'true' || setting === 'false') {
    return { actsAsAlt: setting === 'true', composesText: setting === 'false' }
  }
  const isLeftHeld = (held & 1) !== 0
  const isRightHeld = (held & 2) !== 0
  const [isAltSideHeld, isTextSideHeld] =
    setting === 'left' ? [isLeftHeld, isRightHeld] : [isRightHeld, isLeftHeld]
  return { actsAsAlt: isAltSideHeld, composesText: isTextSideHeld && !isAltSideHeld }
}

function unshiftedCharacter(
  { code }: TerminalOptionShortcutEvent,
  { layoutCharacterForCode }: TerminalOptionShortcutContext
): string | undefined {
  return (code ? layoutCharacterForCode?.(code, false) : undefined) ?? pc101CharacterForCode(code)
}

/** What the key would type with the same Shift state but without Option. */
function characterWithoutOption(
  { code, shiftKey }: TerminalOptionShortcutEvent,
  { layoutCharacterForCode }: TerminalOptionShortcutContext,
  unshifted: string | undefined
): string | undefined {
  if (!code) {
    return undefined
  }
  const shiftedFallback = code.startsWith('Key') ? unshifted?.toUpperCase() : undefined
  return layoutCharacterForCode?.(code, shiftKey) ?? (shiftKey ? shiftedFallback : unshifted)
}

/** The key in the kitty protocol the program asked for, or null when legacy bytes must carry it. */
function resolveKittyOptionKey(
  event: TerminalOptionShortcutEvent,
  context: TerminalOptionShortcutContext,
  flags: number,
  composesText: boolean
): TerminalOptionInput | null {
  if (!kittyEncodesModifiedTextKeys(flags)) {
    return null
  }
  const reportsAllKeys = kittyReportsAllKeysAsEscapeCodes(flags)
  const isNumpad = event.code?.startsWith('Numpad') === true
  const primaryCharacterFallback = optionKittyPrimaryCharacterFallback(event)
  const unshifted = unshiftedCharacter(event, context)
  const withoutOption = characterWithoutOption(event, context, unshifted)
  if (
    !reportsAllKeys &&
    composesText &&
    !isNumpad &&
    isLayoutComposedCharacter(event.key, withoutOption)
  ) {
    return { type: 'sendInput', data: event.key, optionKittyRelease: createRelease(flags) }
  }
  if (!unshifted && !isNumpad && !primaryCharacterFallback) {
    return null
  }
  const data = encodeTerminalOptionKittyEvent(event, {
    flags,
    type: event.repeat === true ? 'repeat' : 'press',
    layoutCharacterForCode: context.layoutCharacterForCode,
    primaryCharacterFallback,
    associatedText: composesText ? event.key : undefined
  })
  return data ? { type: 'sendInput', data, optionKittyRelease: createRelease(flags) } : null
}

/** ESC-prefixed bytes for an Option key without Shift, or null when macOS or xterm handles the key. */
function resolveLegacyOptionKey(
  event: TerminalOptionShortcutEvent,
  context: TerminalOptionShortcutContext,
  actsAsAlt: boolean
): TerminalOptionInput | null {
  if (event.shiftKey) {
    return null
  }
  const character = unshiftedCharacter(event, context)
  if (actsAsAlt) {
    return character ? { type: 'sendInput', data: `\x1b${character}` } : null
  }
  const wordKey = event.code ? READLINE_OPTION_WORD_KEYS.get(event.code) : undefined
  // Non-US Option characters (Croatian-PC `[` `{` `“`) are text.
  return wordKey &&
    (event.key === wordKey.optionCharacter || !isLayoutComposedCharacter(event.key, character))
    ? { type: 'sendInput', data: wordKey.data }
    : null
}

/** A dead key (an accent waiting for its letter) is an Alt chord only without Shift; otherwise macOS composes it. */
function resolveDeadOptionKey(
  event: TerminalOptionShortcutEvent,
  context: TerminalOptionShortcutContext,
  flags: number,
  actsAsAlt: boolean
): TerminalOptionShortcutAction | null {
  const isAlwaysAlt = context.macOptionAsAlt === 'true'
  const reportsKeyUp = (flags & KITTY_REPORT_EVENT_TYPES) !== 0
  // Why: with Option fully set to Alt, xterm already sends dead letter keys but drops dead symbols.
  const xtermSendsIt =
    isAlwaysAlt && (event.isComposing === true || event.code?.startsWith('Key') === true)
  if (actsAsAlt && !event.shiftKey && !xtermSendsIt) {
    const kitty = isAlwaysAlt ? resolveKittyOptionKey(event, context, flags, false) : null
    if (kitty) {
      return kitty
    }
    const chord = resolveLegacyOptionKey(event, context, actsAsAlt)
    if (chord) {
      return reportsKeyUp ? { ...chord, consumeOptionKeyUp: true } : chord
    }
  }
  return !isAlwaysAlt && reportsKeyUp ? { type: 'trackNativeOptionDeadKey' } : null
}

/** What Orca sends for a macOS Option key, or null to leave it to xterm and macOS. */
export function resolveTerminalOptionShortcutAction(
  event: TerminalOptionShortcutEvent,
  context: TerminalOptionShortcutContext
): TerminalOptionShortcutAction | null {
  if (!context.isMac || event.metaKey || event.ctrlKey || !event.altKey) {
    return null
  }
  const { macOptionAsAlt, optionKeyLocations } = context
  const { actsAsAlt, composesText } = resolveOptionRole(macOptionAsAlt, optionKeyLocations)
  const flags = context.getKittyKeyboardFlags()
  if (event.key === 'Dead') {
    return resolveDeadOptionKey(event, context, flags, actsAsAlt)
  }
  // Without kitty flags xterm sends Alt chords itself when Option is fully set to Alt.
  if (isImeOwnedKey(event) || (macOptionAsAlt === 'true' && flags === 0)) {
    return null
  }
  return (
    resolveKittyOptionKey(event, context, flags, composesText) ??
    resolveLegacyOptionKey(event, context, actsAsAlt)
  )
}
