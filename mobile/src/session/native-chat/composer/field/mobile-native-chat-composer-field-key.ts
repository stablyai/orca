import { isAndroidUserAgent } from '../../../../platform/text-input/live-input-composing-range'

// Modern Hangul letters and syllables. Archaic letters such as ㆍ are Cheonjiin's unfinished vowel strokes.
const HANGUL_TEXT = /^[ㄱ-ㅣ가-힣]+$/

const SPACE_KEY_TEXT = /^[^\S\r\n]$/

export const isSpaceKeyText = (text: string | null): boolean =>
  text !== null && SPACE_KEY_TEXT.test(text)

export type MobileNativeChatComposerFieldKey = Pick<
  KeyboardEvent,
  'key' | 'keyCode' | 'isComposing' | 'repeat' | 'shiftKey' | 'altKey' | 'metaKey' | 'ctrlKey'
>

export type MobileNativeChatComposerFieldKeyContext = {
  /** Text of the open IME composition, from its last compositionupdate. */
  composingText: string
  primaryModifier: 'Meta' | 'Control'
  canSubmit: boolean
  canAcceptSuggestion: boolean
}

/** `swallow` blocks a held key's repeats without acting on them again. */
export type MobileNativeChatComposerFieldKeyAction =
  | 'pass'
  | 'swallow'
  | 'newline'
  | 'submit'
  | 'accept-suggestion'

export function mobileNativeChatComposerFieldKeyAction(
  key: MobileNativeChatComposerFieldKey,
  context: MobileNativeChatComposerFieldKeyContext
): MobileNativeChatComposerFieldKeyAction {
  if (key.keyCode === 229) {
    return 'pass'
  }
  const submit =
    context.canSubmit &&
    key.key === 'Enter' &&
    !key.shiftKey &&
    !key.altKey &&
    (context.primaryModifier === 'Meta' ? key.metaKey && !key.ctrlKey : key.ctrlKey && !key.metaKey)
  // Samsung Keyboard passes the send chord through mid-syllable as a real key (keyCode 13, not 229) and leaves
  // the composition open. Hangul has no conversion step, so a composing syllable, already in the value, is final
  // text and the chord acts as it would after a commit. Text in other scripts may still need conversion.
  if (
    key.isComposing &&
    !(submit && key.keyCode === 13 && HANGUL_TEXT.test(context.composingText))
  ) {
    return 'pass'
  }
  // ProseMirror skips Enter on Android Chrome, including hardware keyboard shortcuts.
  if (
    key.key === 'Enter' &&
    key.keyCode === 13 &&
    key.altKey !== key.shiftKey &&
    !key.ctrlKey &&
    !key.metaKey &&
    isAndroidUserAgent()
  ) {
    return key.repeat ? 'swallow' : 'newline'
  }
  if (
    context.canAcceptSuggestion &&
    !key.shiftKey &&
    !key.altKey &&
    !key.metaKey &&
    !key.ctrlKey &&
    (key.key === 'Tab' || key.key === 'ArrowRight')
  ) {
    return key.repeat ? 'swallow' : 'accept-suggestion'
  }
  if (!submit) {
    return 'pass'
  }
  return key.repeat ? 'swallow' : 'submit'
}
