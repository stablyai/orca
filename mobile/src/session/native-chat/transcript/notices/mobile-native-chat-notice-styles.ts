import { StyleSheet } from 'react-native'

/** A notice card on the transcript: card fill, hairline edge, radius lg, 12 padding. */
export const NOTICE_CARD_CLASS = 'gap-2 rounded-lg border-separator bg-card p-3'
/** A card with a tone glyph leading its text. */
export const NOTICE_TONE_CARD_CLASS =
  'flex-row items-start gap-2 rounded-lg border-separator bg-card p-3'
export const HAIRLINE_BORDER = { borderWidth: StyleSheet.hairlineWidth } as const
/** Centres a 16 glyph on the first 22 pt body line. */
export const NOTICE_TONE_ICON = { marginTop: 3 } as const
