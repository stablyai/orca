import type { RefObject } from 'react'
import type { TextInputProps, TextInputInstance } from 'react-native'
import { themedStyleSheet } from '../../../../theme/themed-styles'

export type MobileNativeChatComposerFieldHandle = {
  /** Live field text when the platform can diverge from `value` (web IME); null when `value` is authoritative. */
  readLiveValue: () => string | null
  /** Marks the shown text consumed by a send or clear so clearing `value` resets any matching open composition. */
  markSent: (shown: string) => void
}

/** Resolves the outgoing shown/raw text from the live field when it diverges from React's `value`. */
export function resolveMobileNativeChatLiveSendText(input: {
  fieldHandleRef: RefObject<MobileNativeChatComposerFieldHandle | null>
  value: string
  displayText: string
  reconcileFieldText: (shown: string) => string
}): { sendShown: string; sendText: string } {
  const liveShown = input.fieldHandleRef.current?.readLiveValue() ?? null
  const sendShown = liveShown ?? input.displayText
  const sendText =
    liveShown !== null && liveShown !== input.displayText
      ? input.reconcileFieldText(liveShown)
      : input.value
  return { sendShown, sendText }
}

export type MobileNativeChatComposerFieldProps = Omit<
  TextInputProps,
  'value' | 'children' | 'onScroll' | 'style'
> & {
  value: string
  skillToken: string | null
  /** Changes when the field switches to another chat/item draft without unmounting; discards any prior IME state. */
  scopeKey?: string | null
  fieldHandleRef?: RefObject<MobileNativeChatComposerFieldHandle | null>
  onKeyboardSubmit?: () => void
  /** Accepts an active ghost prompt suggestion from a hardware keyboard (Tab / ArrowRight). */
  onAcceptSuggestion?: () => void
  /** The page's DOM paste event; native fields have none. */
  onWebPaste?: (event: ClipboardEvent) => void
  // Dictation heard so far, shown between the draft's halves without becoming part of its value.
  dictationPreview?: { before: string; text: string; after: string } | null
  ref?: RefObject<TextInputInstance | null>
  /** Raises the empty field's floor to fit a multi-line ghost suggestion without clipping. */
  minHeight?: number
  /** Lowers the field's height cap (never raises it, on either platform); it scrolls past it. */
  maxHeight?: number
}

// Use the field’s exact font so the web overlay and transparent textarea occupy identical space.
export const mobileNativeChatComposerSkillStylesSheet = themedStyleSheet((colors) => ({
  token: {
    color: colors.skillToken,
    backgroundColor: colors.skillTokenSurface
  },
  dictationPreview: {
    color: colors.textMuted
  }
}))
