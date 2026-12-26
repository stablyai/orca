// The one surface for a card in a chat. Only something that waits on you gets one, so it is the
// composer's own surface: this is where you answer. Buttons sit a small inset inside the card and
// share its curve; the words start a second inset further in.
import type { TextStyle } from 'react-native'
import { chatReadingSize } from '../../../../theme/chat-reading-size'
import { radii, spacing, type MobilePalette } from '../../../../theme/mobile-theme'
import { scaledType } from '../messages/mobile-native-chat-message-styles'

/** Between the card's edge and its buttons, and between two buttons. */
export const CHAT_CARD_INSET = spacing.sm
/** A logo or glyph beside a card's title. */
export const CHAT_CARD_ICON = 22
/** Every button on a card, and every line to type in. */
export const CHAT_CARD_BUTTON = 44
const BORDER = 1

export const chatCardSurface = (colors: MobilePalette) => ({
  padding: CHAT_CARD_INSET - BORDER,
  paddingTop: spacing.md + BORDER,
  borderWidth: BORDER,
  borderColor: colors.composerBorder,
  // Its buttons are radii.control, an inset in.
  borderRadius: radii.control + CHAT_CARD_INSET,
  backgroundColor: colors.composerSurface
})

/** A card's title, at the reply's own size. */
export function chatCardTitleType(fontScale: number): TextStyle {
  return { ...scaledType(chatReadingSize().body, fontScale), fontWeight: '600' }
}
/** A question is read as words, at the reply's own size and leading. */
export function chatCardQuestionType(fontScale: number): TextStyle {
  const { body, leading } = chatReadingSize()
  return scaledType(body, fontScale, leading - body)
}
/** The line under a title. */
export function chatCardTextType(fontScale: number): TextStyle {
  const { row, rowLeading } = chatReadingSize()
  return scaledType(row + 1, fontScale, rowLeading - row)
}
/** A choice's name. */
export function chatCardLabelType(fontScale: number): TextStyle {
  return { ...chatCardTextType(fontScale), fontWeight: '500' }
}
