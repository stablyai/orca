import { spacing, type } from '../../theme/mobile-theme'
import { themedStyles } from '../../theme/themed-styles'
import { stylesSheet } from './mobile-markdown-styles'

// One reading size for replies and your messages; headings step up from it, not from a separate role.
const CHAT_BODY = 17
// Roomy leading (about 1.47) like the big chat apps, so long replies read evenly.
const chatText = { fontSize: CHAT_BODY, lineHeight: 25 }

/** The chat's ramp on the same styles: prose at 17/25, a `##` two over it and a `###` at it in bold,
 *  code and tables a step under it. The text size setting multiplies it; at the default size it draws
 *  these sizes exactly. */
export const chatStylesSheet = themedStyles((_colors, scheme) => {
  const base = stylesSheet.resolve(scheme)
  return {
    ...base,
    root: { gap: spacing.md },
    paragraph: { ...base.paragraph, ...chatText },
    heading: { ...base.heading, ...chatText, fontWeight: '600' as const },
    headingLarge: { ...type.detailTitle, fontSize: CHAT_BODY + 2, lineHeight: 26 },
    headingTitle: type.chatHeading1,
    // 18 above a heading and 8 under it, against the 12 between other blocks.
    headingSpacing: { marginTop: 18 - spacing.md, marginBottom: spacing.sm - spacing.md },
    inlineCode: { ...base.inlineCode, fontSize: Math.round(CHAT_BODY * 0.9) },
    sup: { ...base.sup, fontSize: type.chatMeta.fontSize },
    sub: { ...base.sub, fontSize: type.chatMeta.fontSize },
    quoteText: { ...base.quoteText, ...chatText },
    codeText: { ...base.codeText, fontSize: 15, lineHeight: 21 },
    tableCell: {
      ...base.tableCell,
      fontSize: 16,
      lineHeight: 22,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm
    },
    list: { gap: spacing.xsm },
    calloutTitleText: { ...base.calloutTitleText, fontSize: CHAT_BODY },
    markerIcon: { width: CHAT_BODY },
    listMarker: { ...base.listMarker, ...chatText },
    listText: { ...base.listText, ...chatText }
  }
})

export type MarkdownRamp = 'compact' | 'chat'
