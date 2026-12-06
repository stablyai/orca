import { themedStyles } from '../../theme/themed-styles'
import { textStyles } from '../../ui/theme/tokens'
import { stylesSheet, type MarkdownStyles } from './mobile-markdown-styles'

const chatText = textStyles.body

/** The chat's ramp on the same styles: prose on Paper's body, headings on headline and title, code on
 *  mono. The text size setting multiplies it; at the default size it draws these sizes exactly. */
export const chatStylesSheet = themedStyles((_colors, scheme): MarkdownStyles => {
  const base = stylesSheet.resolve(scheme)
  return {
    ...base,
    root: { gap: 12 },
    paragraph: { ...base.paragraph, ...chatText },
    heading: { ...base.heading, ...textStyles.body },
    headingLarge: { ...textStyles.title },
    headingTitle: { ...textStyles.title },
    // 16 above a heading and 8 under it, against the 12 between other blocks.
    headingSpacing: { marginTop: 4, marginBottom: -4 },
    inlineCode: { ...base.inlineCode, fontSize: textStyles.footnote.fontSize },
    sup: { ...base.sup, fontSize: textStyles.caption.fontSize },
    sub: { ...base.sub, fontSize: textStyles.caption.fontSize },
    quoteText: { ...base.quoteText, ...chatText },
    codeText: { ...base.codeText, ...textStyles.footnote },
    tableCell: { ...base.tableCell, ...chatText },
    list: { gap: 8 },
    calloutTitleText: { ...base.calloutTitleText, fontSize: chatText.fontSize },
    markerIcon: { width: 20 },
    listMarker: { ...base.listMarker, ...chatText },
    listText: { ...base.listText, ...chatText }
  }
})

export type MarkdownRamp = 'compact' | 'chat'
