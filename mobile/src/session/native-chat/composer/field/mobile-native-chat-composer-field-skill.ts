import type { RefObject } from 'react'
import type { TextInputProps, TextInputInstance } from 'react-native'
import { themedStyleSheet } from '../../../../theme/themed-styles'
import type { ComposerRoomMention } from '../menus/MobileNativeChatComposerMenu'
import type { MentionBots } from '../menus/use-mobile-native-chat-mention-bots'
import type { MobileSelectionEvent } from '../../../../dictation/mobile-dictation-text-insertion'

export type MobileNativeChatComposerFieldProps = Omit<
  TextInputProps,
  'value' | 'children' | 'onScroll' | 'style' | 'onSelectionChange' | 'onFocus' | 'onBlur'
> & {
  value: string
  skillToken: string | null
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
  onSelectionChange?: (event: MobileSelectionEvent) => void
  onFocus?: () => void
  onBlur?: () => void
  /** The user's own tap, click or key on the field (null for a press), never dictation's writes or IME composing. */
  onUserPress?: (key: string | null) => void
  /** The host's bots, whose current name and picture a picked bot's pill shows on the page. */
  mentionBots?: MentionBots
  /** Attached photos; the page shows each `[Image #N]` naming one as a pill. */
  imageCount?: number
  roomMentions?: readonly ComposerRoomMention[]
  draftScopeKey?: string | null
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
