import { spacing, type } from '../../theme/mobile-theme'
import { themedStyles } from '../../theme/themed-styles'
import { stylesSheet } from './mobile-markdown-styles'

const chatText = { fontSize: type.chatBody.fontSize, lineHeight: type.chatBody.lineHeight }

/** The chat's ramp on the same styles: prose on chatBody, headings and code on their roles. The text
 *  size setting multiplies it; at the default size it draws these sizes exactly. */
export const chatStylesSheet = themedStyles((_colors, scheme) => {
  const base = stylesSheet.resolve(scheme)
  return {
    ...base,
    root: { gap: spacing.md },
    paragraph: { ...base.paragraph, ...chatText },
    heading: { ...base.heading, ...type.chatHeading3 },
    headingLarge: type.detailTitle,
    headingTitle: type.chatHeading1,
    // 16 above a heading and 6 under it, against the 12 between other blocks.
    headingSpacing: { marginTop: spacing.xs, marginBottom: spacing.xsm - spacing.md },
    inlineCode: { ...base.inlineCode, fontSize: type.code.fontSize },
    sup: { ...base.sup, fontSize: type.chatMeta.fontSize },
    sub: { ...base.sub, fontSize: type.chatMeta.fontSize },
    quoteText: { ...base.quoteText, ...chatText },
    codeText: { ...base.codeText, fontSize: type.code.fontSize, lineHeight: type.code.lineHeight },
    tableCell: {
      ...base.tableCell,
      fontSize: type.body.fontSize,
      lineHeight: type.body.lineHeight
    },
    list: { gap: spacing.xsm },
    calloutTitleText: { ...base.calloutTitleText, fontSize: type.chatBody.fontSize },
    markerIcon: { width: type.chatBody.fontSize },
    listMarker: { ...base.listMarker, ...chatText },
    listText: { ...base.listText, ...chatText }
  }
})

export type MarkdownRamp = 'compact' | 'chat'
