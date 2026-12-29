import { StyleSheet } from 'react-native'
import { chatReadingSize } from '../../theme/chat-reading-size'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyles } from '../../theme/themed-styles'
import { stylesSheet } from './mobile-markdown-styles'

// The chat's spacing rules: prose paragraphs 12 apart, 16 above a heading and 8 under it, list items 8.
const BLOCK_GAP = 12

/** The chat's ramp on the same styles: prose at the reading size, headings a small step over it in
 *  semibold, code and tables a step under it, and few boxes. The text size setting multiplies it; at the
 *  default size it draws these sizes exactly. */
export const chatStylesSheet = themedStyles((colors, scheme) => {
  const base = stylesSheet.resolve(scheme)
  // One reading size for replies and your messages: the platform's own (16/24 Android, 17/25 iPhone).
  const reading = chatReadingSize()
  const CHAT_BODY = reading.body
  const chatText = { fontSize: CHAT_BODY, lineHeight: reading.leading }
  return {
    ...base,
    root: { gap: BLOCK_GAP },
    paragraph: { ...base.paragraph, ...chatText },
    heading: { ...base.heading, ...chatText, fontWeight: '600' as const },
    headingLarge: { fontSize: CHAT_BODY + 2, lineHeight: chatText.lineHeight + 2 },
    headingTitle: {
      fontSize: CHAT_BODY + 4,
      lineHeight: chatText.lineHeight + 4,
      letterSpacing: -0.2
    },
    headingSpacing: { marginTop: spacing.lg - BLOCK_GAP, marginBottom: spacing.sm - BLOCK_GAP },
    // The code face alone marks it: replies name so many paths and functions that a chip on each
    // speckles the text.
    inlineCode: {
      ...base.inlineCode,
      fontSize: Math.round(CHAT_BODY * 0.875),
      backgroundColor: 'transparent',
      borderRadius: 0,
      paddingHorizontal: 0
    },
    sup: { ...base.sup, fontSize: type.chatMeta.fontSize },
    sub: { ...base.sub, fontSize: type.chatMeta.fontSize },
    quoteText: { ...base.quoteText, ...chatText },
    codeFade: { backgroundColor: colors.markdownCodeBlockOnChat },
    codeText: { ...base.codeText, fontSize: CHAT_BODY - 3, lineHeight: chatText.lineHeight - 4 },
    // Open, as the big chat apps draw one: a stronger rule under the header, hairlines between rows.
    tableFrame: {
      ...base.tableFrame,
      borderWidth: 0,
      borderRadius: 0,
      backgroundColor: 'transparent'
    },
    tableFade: { backgroundColor: colors.chatCanvas },
    table: { ...base.table, backgroundColor: 'transparent' },
    tableCellText: {
      fontSize: CHAT_BODY - 1,
      lineHeight: chatText.lineHeight - 2,
      color: colors.chatForegroundStrong
    },
    tableCell: {
      ...base.tableCell,
      borderRightWidth: 0,
      borderBottomWidth: StyleSheet.hairlineWidth,
      paddingLeft: 0,
      paddingRight: 20,
      paddingVertical: 9
    },
    tableCellLastColumn: { borderRightWidth: 0, paddingRight: 0 },
    tableHeaderText: {
      fontWeight: '600' as const,
      fontSize: reading.row,
      lineHeight: reading.rowLeading,
      color: colors.textSecondary
    },
    tableHeader: {
      backgroundColor: 'transparent',
      borderBottomWidth: 1,
      borderColor: colors.markdownRule,
      paddingTop: 0,
      paddingBottom: spacing.sm
    },
    list: { gap: spacing.sm },
    calloutTitleText: { ...base.calloutTitleText, fontSize: CHAT_BODY },
    markerIcon: { width: CHAT_BODY },
    listMarker: { ...base.listMarker, ...chatText },
    listText: { ...base.listText, ...chatText }
  }
})

export type MarkdownRamp = 'compact' | 'chat'
