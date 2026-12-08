import { StyleSheet, type TextStyle } from 'react-native'
import { codeFontFamily } from '../../theme/mobile-code-font'
import { themedStyleSheet, themedStyles } from '../../theme/themed-styles'
import { radii, textStyles as paperTextStyles, type UiTextStyle } from '../../ui/theme/tokens'
import { uiColorsForScheme } from '../../ui/theme/use-ui-colors'
import { PRESS_OPACITY } from '../../ui/motion'

/** Lifts the subhead base to body text for documents (file preview, PR bodies); headings scale with it. */
export const MOBILE_MARKDOWN_DOCUMENT_SCALE =
  paperTextStyles.body.fontSize / paperTextStyles.subhead.fontSize

// Typed as numbers so the chat ramp can set its own sizes.
const textStyles: Record<UiTextStyle, { fontSize: number; lineHeight: number }> = paperTextStyles

// Typed as number so the chat ramp can set its own gaps.
const BLOCK_GAP: number = 16
const LIST_GAP: number = 8

// The compact ramp (Tasks, PR bodies, files): prose on Paper's subhead, headings on headline and title.
export const stylesSheet = themedStyleSheet((_palette, scheme) => {
  const colors = uiColorsForScheme(scheme)
  return {
    root: { gap: BLOCK_GAP },
    paragraph: {
      ...textStyles.subhead,
      color: colors.foreground
    },
    heading: {
      ...textStyles.subhead,
      fontWeight: '600',
      color: colors.foreground
    },
    headingLarge: { ...textStyles.body },
    headingTitle: { ...textStyles.title },
    bold: {
      fontWeight: '700',
      color: colors.foreground
    },
    italic: {
      fontStyle: 'italic'
    },
    strike: {
      textDecorationLine: 'line-through'
    },
    // In the text's own colour, told apart by a muted underline rather than the accent.
    link: {
      textDecorationLine: 'underline',
      textDecorationColor: colors.mutedForeground
    },
    // A soft fill without an edge; translucent so it reads in your bubble, quotes and tables too.
    inlineCode: {
      fontFamily: codeFontFamily,
      fontSize: textStyles.footnote.fontSize,
      color: colors.foreground,
      backgroundColor: colors.fill,
      borderRadius: radii.sm,
      paddingHorizontal: 4
    },
    // GitHub's inline tags: raised and lowered small text, a key cap, an insertion.
    sup: { fontSize: textStyles.caption.fontSize, position: 'relative', top: -5 },
    sub: { fontSize: textStyles.caption.fontSize, position: 'relative', top: 3 },
    kbd: { borderWidth: 1, borderColor: colors.separator },
    ins: { textDecorationLine: 'underline' },
    // Desktop's mention chip: medium weight on a fill that reads on any surface, the user bubble too.
    mention: {
      fontWeight: '500',
      color: colors.foreground,
      backgroundColor: colors.fill,
      borderRadius: radii.sm
    },
    inlineCodeLink: {
      textDecorationLine: 'underline',
      textDecorationColor: colors.mutedForeground
    },
    callout: {
      borderLeftWidth: 2,
      borderTopRightRadius: radii.lg,
      borderBottomRightRadius: radii.lg,
      backgroundColor: colors.card,
      paddingHorizontal: 12,
      paddingVertical: 8,
      gap: 8
    },
    calloutTitle: { flexDirection: 'row', alignItems: 'center', gap: 4 },
    calloutTitleText: { fontSize: textStyles.subhead.fontSize, fontWeight: '600' },
    quote: {
      borderLeftWidth: 2,
      borderLeftColor: colors.separator,
      borderTopRightRadius: radii.lg,
      borderBottomRightRadius: radii.lg,
      backgroundColor: colors.card,
      paddingHorizontal: 12,
      paddingVertical: 8,
      gap: 8
    },
    quoteText: {
      ...textStyles.subhead,
      color: colors.mutedForeground
    },
    // Unclipped, so the header's 44 pt targets reach past its 32 pt line; the code scrolls in its own view.
    codeBlock: {
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.separator,
      borderRadius: radii.lg
    },
    codeHeader: {
      zIndex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
      minHeight: 32,
      paddingLeft: 12,
      paddingRight: 4
    },
    codeLanguage: {
      flexShrink: 1,
      ...textStyles.caption,
      color: colors.mutedForeground
    },
    codeBody: {
      flexDirection: 'row',
      paddingTop: 2,
      paddingBottom: 12
    },
    codeLineNumbers: {
      paddingHorizontal: 8,
      color: colors.mutedForeground,
      textAlign: 'right'
    },
    codeLines: {
      paddingRight: 12
    },
    codeLinesWrapped: {
      flex: 1,
      paddingLeft: 12
    },
    // 32 pt boxes 12 apart, so their 44 pt targets meet without overlapping.
    codeActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12
    },
    codeWrapButton: {
      width: 32,
      height: 32,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radii.md
    },
    codeWrapButtonOn: {
      backgroundColor: colors.fill
    },

    codeText: {
      fontFamily: codeFontFamily,
      ...textStyles.footnote,
      color: colors.foreground
    },
    imageParagraph: {
      gap: 8
    },
    details: {
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.separator,
      borderRadius: radii.lg,
      overflow: 'hidden'
    },
    detailsSummary: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: 8,
      paddingVertical: 4,
      backgroundColor: colors.fill
    },
    detailsSummaryText: { fontWeight: '600', flexShrink: 1 },
    detailsBody: { padding: 8, gap: 12 },
    imageFrame: {
      borderWidth: 1,
      borderColor: colors.separator,
      borderRadius: radii.lg,
      backgroundColor: colors.fill,
      overflow: 'hidden',
      padding: 8
    },
    imageCaption: {
      paddingHorizontal: 8,
      paddingVertical: 4,
      ...textStyles.caption,
      color: colors.mutedForeground
    },
    tableScroll: {
      minWidth: '100%'
    },
    table: {
      flexGrow: 1,
      borderTopWidth: 1,
      borderLeftWidth: 1,
      borderColor: colors.separator,
      borderRadius: radii.lg,
      overflow: 'hidden',
      backgroundColor: colors.card
    },
    tableRow: {
      flexDirection: 'row'
    },
    tableCell: {
      borderRightWidth: 1,
      borderBottomWidth: 1,
      borderColor: colors.separator,
      paddingHorizontal: 8,
      paddingVertical: 4,
      ...textStyles.footnote,
      color: colors.foreground,
      // Every row grows its cells from the same widths, so a short table fills the message aligned.
      flexGrow: 1,
      flexShrink: 0
    },
    tableHeader: {
      fontWeight: '600',
      backgroundColor: colors.fill
    },
    list: { gap: LIST_GAP },
    listItem: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 8
    },
    listItemRtl: { flexDirection: 'row-reverse' },
    listMarker: {
      // A floor, not a width: "10." would wrap inside a fixed 16.
      minWidth: 16,
      ...textStyles.subhead,
      color: colors.mutedForeground,
      textAlign: 'center'
    },
    // A footnote in an RTL row reads "2." right to left, its dot beside the text, as listNumberColumn does for ordered items.
    listMarkerRtl: { writingDirection: 'rtl' },
    listItemBody: {
      flex: 1,
      minWidth: 0,
      gap: 4
    },
    taskMarker: { minWidth: 24, justifyContent: 'center' },
    listText: {
      ...textStyles.subhead,
      color: colors.foreground
    },
    footnoteReference: {
      color: colors.brandText
    },
    rule: {
      marginVertical: 8,
      height: StyleSheet.hairlineWidth,
      backgroundColor: colors.separator
    },
    // A callout's mark and a task's box: the width is the glyph size.
    markerIcon: { width: 16 },
    // Room around a heading after other blocks: none in the compact ramp.
    headingSpacing: {},
    // A control's pressed look inside Markdown (Paper's press opacity).
    pressed: { opacity: PRESS_OPACITY }
  }
})

/** A style's size and line height under the reader's zoom and line spacing; null at 1x, where the sheet holds. */
export function scaledMarkdownText(
  style: { fontSize: number; lineHeight: number },
  textScale: number,
  lineSpacing = 1
): { fontSize: number; lineHeight: number } | null {
  return textScale !== 1 || lineSpacing !== 1
    ? {
        fontSize: style.fontSize * textScale,
        lineHeight: style.lineHeight * textScale * lineSpacing
      }
    : null
}

export type MarkdownStyles = ReturnType<typeof stylesSheet.resolve>

export type MarkdownTone = {
  text: TextStyle | null
  secondary: TextStyle | null
  link: TextStyle | null
  inlineCode: TextStyle | null
  /** Headings, where they differ from `text`. */
  heading?: TextStyle | null
}

export type MarkdownToneName =
  | 'default'
  | 'userMessage'
  | 'reply'
  | 'strong'
  | 'medium'
  | 'muted'
  | 'quiet'

export const DEFAULT_MARKDOWN_TONE: MarkdownTone = {
  text: null,
  secondary: null,
  link: null,
  inlineCode: null
}

/** Colours and weight over the styles above, for one surface. The default tone overrides nothing. */
export const markdownTonesSheet = themedStyles(
  (_palette, scheme): Record<MarkdownToneName, MarkdownTone> => {
    const colors = uiColorsForScheme(scheme)
    return {
      default: DEFAULT_MARKDOWN_TONE,
      // A card's title: the question an agent asks.
      strong: { text: { fontWeight: '600' }, secondary: null, link: null, inlineCode: null },
      // The answer card's question: body size, lighter than its options' bold labels.
      medium: { text: { fontWeight: '500' }, secondary: null, link: null, inlineCode: null },
      // Settled text beside a receipt's muted answer.
      muted: { ...DEFAULT_MARKDOWN_TONE, text: { color: colors.mutedForeground } },
      // Text under the heading it follows, such as an item's description under its title.
      quiet: { ...DEFAULT_MARKDOWN_TONE, text: { color: colors.mutedForeground } },
      // An agent's reply in the chat: foreground, headings too.
      reply: {
        text: { color: colors.foreground },
        secondary: null,
        link: null,
        inlineCode: null,
        heading: { color: colors.foreground }
      },
      // Your own message's bubble: foreground; links and code keep their chat colors.
      userMessage: { ...DEFAULT_MARKDOWN_TONE, text: { color: colors.foreground } }
    }
  }
)

/** The pressed look of a control inside Markdown (Paper's press opacity). */
export const markdownPressed = { opacity: PRESS_OPACITY } as const
