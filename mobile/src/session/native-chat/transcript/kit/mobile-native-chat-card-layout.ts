// Every boxed card in a chat shares one edge and one column, so stacked cards line up: a plain edge with
// no fill, as the changed-files card has, a leading slot, then the words.
import { StyleSheet } from 'react-native'
import { radii, spacing, type MobilePalette } from '../../../../theme/mobile-theme'

/** The slot for a card's icon, logo or face. */
export const CHAT_CARD_SLOT = 32
export const CHAT_CARD_INSET = spacing.md
export const CHAT_CARD_GAP = spacing.md
/** Where a card's words start, from its edge. */
export const CHAT_CARD_TEXT = CHAT_CARD_INSET + CHAT_CARD_SLOT + CHAT_CARD_GAP

export const chatCardEdge = (colors: MobilePalette) => ({
  borderWidth: StyleSheet.hairlineWidth,
  borderColor: colors.borderSubtle,
  borderRadius: radii.surface
})
