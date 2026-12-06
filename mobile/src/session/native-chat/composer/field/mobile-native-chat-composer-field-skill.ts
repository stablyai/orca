import type { RefObject } from 'react'
import type { TextInputProps, TextInputInstance } from 'react-native'

export type MobileNativeChatComposerFieldProps = Omit<
  TextInputProps,
  'value' | 'children' | 'onScroll' | 'style'
> & {
  value: string
  skillToken: string | null
  onKeyboardSubmit?: () => void
  /** The page's DOM paste event; native fields have none. */
  onWebPaste?: (event: ClipboardEvent) => void
  // Dictation heard so far, shown between the draft's halves without becoming part of its value.
  dictationPreview?: { before: string; text: string; after: string } | null
  ref?: RefObject<TextInputInstance | null>
  /** Lowers the field's height cap (never raises it, on either platform); it scrolls past it. */
  maxHeight?: number
}

// The field's exact font, so the web overlay and the transparent textarea occupy identical space.
export const COMPOSER_SKILL_TOKEN_CLASS = 'bg-brand-subtle text-brand-text'
export const COMPOSER_DICTATION_PREVIEW_CLASS = 'text-muted-foreground'
