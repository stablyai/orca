import { StyleSheet, type TextStyle } from 'react-native'
import { radii, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, themedStyles } from '../../theme/themed-styles'

/** Lifts the 13pt base to 14pt body text for documents (file preview, PR bodies); headings scale with it. */
export const MOBILE_MARKDOWN_DOCUMENT_SCALE = 14 / 13

// Typed as number so the chat ramp can set its own gaps.
const BLOCK_GAP: number = spacing.lg
const LIST_GAP: number = spacing.sm
const INLINE_CODE_RADIUS: number = radii.mark
const TABLE_RADIUS: number = radii.surface

// Typed as numbers, not the spacing tokens' literals, so the chat ramp can pad its cells more and still
// share this sheet's type.
const tableCellPadding: { paddingHorizontal: number; paddingVertical: number } = {
  paddingHorizontal: spacing.sm,
  paddingVertical: spacing.xs
}

export const stylesSheet = themedStyleSheet((colors) => ({
  root: { gap: BLOCK_GAP },
  paragraph: {
    fontSize: 13,
    lineHeight: 21,
    color: colors.textPrimary
  },
  heading: {
    fontSize: 14,
    lineHeight: 21,
    fontWeight: '600',
    color: colors.textPrimary
  },
  headingLarge: {
    fontSize: 16,
    lineHeight: 23
  },
  headingTitle: {
    fontSize: 18,
    lineHeight: 25
  },
  // Weight alone: a brighter colour on top would make it louder than the headings.
  bold: {
    fontWeight: '600'
  },
  italic: {
    fontStyle: 'italic'
  },
  strike: {
    textDecorationLine: 'line-through'
  },
  // In the text's own colour, told apart by a faint underline rather than the accent.
  link: {
    textDecorationLine: 'underline',
    textDecorationColor: colors.markdownRule
  },
  // A faint tint in the text's own colour, a step smaller than the text around it; translucent so it
  // reads in your bubble, quotes and tables too.
  inlineCode: {
    fontFamily: typography.monoFamily,
    fontSize: 11,
    backgroundColor: colors.markdownCodeFill,
    borderRadius: INLINE_CODE_RADIUS,
    paddingHorizontal: 4
  },
  // GitHub's inline tags: raised and lowered small text, a key cap, an insertion.
  sup: { fontSize: 10, position: 'relative', top: -5 },
  sub: { fontSize: 10, position: 'relative', top: 3 },
  kbd: { borderWidth: 1, borderColor: colors.borderSubtle },
  ins: { textDecorationLine: 'underline' },
  // Desktop's mention chip: medium weight on a fill that reads on any surface, the user bubble too.
  mention: {
    fontWeight: '500',
    color: colors.textPrimary,
    backgroundColor: colors.translucentFill,
    borderRadius: radii.mark
  },
  // The code face of a link without its fill: the underline marks it.
  inlineCodeLink: {
    backgroundColor: 'transparent',
    paddingHorizontal: 0
  },
  // A GitHub alert as GitHub draws it: a bar in its kind's colour and a coloured title, no box.
  callout: {
    borderLeftWidth: 3,
    paddingLeft: 14,
    gap: spacing.sm
  },
  calloutTitle: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  calloutTitleText: { fontSize: 13, fontWeight: '500' },
  // A bar and quieter words, as GitHub draws it: no box around a quote.
  quote: {
    borderLeftWidth: 3,
    borderLeftColor: colors.markdownRule,
    paddingLeft: 14,
    gap: spacing.sm
  },
  quoteText: {
    fontSize: 13,
    lineHeight: 21,
    color: colors.textSecondary
  },
  // One quiet fill, no edge. Unclipped, so the copy button's 44 pt target reaches past its 36 pt line;
  // the code scrolls in its own view.
  codeBlock: {
    backgroundColor: colors.markdownCodeBlock,
    borderRadius: radii.surface
  },
  codeHeader: {
    // On web, leaving the action buttons selectable adds blank lines to copied text.
    userSelect: 'none',
    zIndex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    minHeight: 36,
    paddingLeft: 14,
    paddingRight: spacing.xs
  },
  codeLanguage: {
    flexShrink: 1,
    fontSize: typography.metaSize,
    color: colors.textMuted
  },
  codeBody: {
    paddingBottom: 14
  },
  codeLines: {
    paddingHorizontal: 14
  },
  // The ground a long line fades into at the scroll's edge; GitHub surfaces vary, so only chat sets one.
  codeFade: { backgroundColor: 'transparent' },
  // Column flow avoids web flex-row min-width:auto overflow on wrapped Text.
  codeLinesWrapped: { minWidth: 0 },
  // 32 pt boxes 12 apart, so their 44 pt targets meet without overlapping.
  codeActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md
  },
  codeWrapButton: {
    width: spacing.xxl,
    height: spacing.xxl,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.control
  },
  codeWrapButtonOn: {
    backgroundColor: colors.translucentFill
  },

  codeText: {
    fontFamily: typography.monoFamily,
    fontSize: 11,
    lineHeight: 16,
    color: colors.textPrimary
  },
  imageParagraph: {
    gap: spacing.sm
  },
  details: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    borderRadius: radii.surface,
    overflow: 'hidden'
  },
  detailsSummary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    backgroundColor: colors.bgRaised
  },
  detailsSummaryText: { fontWeight: '600', flexShrink: 1 },
  detailsBody: { padding: spacing.sm, gap: spacing.md },
  imageFrame: {
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: radii.surface,
    backgroundColor: colors.bgRaised,
    overflow: 'hidden',
    padding: spacing.sm
  },
  imageCaption: {
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    fontSize: 11,
    color: colors.textSecondary
  },
  // The table's frame and the ground its overflow fades into: framed like GitHub here, open in chat.
  tableFrame: {
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: TABLE_RADIUS,
    overflow: 'hidden',
    backgroundColor: colors.chatPanel
  },
  tableFade: { backgroundColor: colors.chatPanel },
  tableScroll: {
    minWidth: '100%'
  },
  table: {
    flexGrow: 1,
    backgroundColor: colors.chatPanel
  },
  tableRow: {
    flexDirection: 'row'
  },
  tableCell: {
    borderRightWidth: 1,
    borderBottomWidth: 1,
    borderColor: colors.borderSubtle,
    ...tableCellPadding,
    // Every row grows its cells from the same widths, so a short table fills the message aligned.
    flexGrow: 1,
    flexShrink: 0
  },
  tableCellLastColumn: { borderRightWidth: 0 },
  tableCellLastRow: { borderBottomWidth: 0 },
  tableHeader: { backgroundColor: colors.bgRaised },
  tableCellText: { fontSize: 12, lineHeight: 17, color: colors.textPrimary },
  tableHeaderText: { fontSize: 12, lineHeight: 17, fontWeight: '600' },
  list: { gap: LIST_GAP },
  listItem: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm
  },
  // A bullet's column holds its own space before the words.
  listItemBullet: { gap: 0 },
  listItemRtl: { flexDirection: 'row-reverse' },
  // An ordered item's number, right-aligned in its column (listNumberColumn).
  listMarker: {
    fontSize: 13,
    lineHeight: 21,
    color: colors.textSecondary,
    textAlign: 'right'
  },
  // A drawn bullet, hung close to its words; the colour stays visible beside the text.
  bulletMark: { backgroundColor: colors.textSecondary },
  bulletRing: { borderColor: colors.textSecondary },
  // A footnote in an RTL row reads "2." right to left, its dot beside the text, as listNumberColumn does for ordered items.
  listMarkerRtl: { writingDirection: 'rtl' },
  listItemBody: {
    flex: 1,
    minWidth: 0,
    gap: spacing.xs
  },
  taskMarker: { minWidth: 22, justifyContent: 'center' },
  listText: {
    fontSize: 13,
    lineHeight: 21,
    color: colors.textPrimary
  },
  footnoteReference: {
    color: colors.accentBlue
  },
  rule: {
    marginVertical: spacing.sm,
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderSubtle
  },
  // A callout's mark and a task's box: the width is the glyph size.
  markerIcon: { width: 14 },
  // Room around a heading after other blocks: none in the compact ramp.
  headingSpacing: {}
}))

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
  | 'explanation'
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
  (colors): Record<MarkdownToneName, MarkdownTone> => ({
    default: DEFAULT_MARKDOWN_TONE,
    // A card's title: the question an agent asks.
    strong: { text: { fontWeight: '600' }, secondary: null, link: null, inlineCode: null },
    // What an answer card says around the sentence that asks.
    explanation: { ...DEFAULT_MARKDOWN_TONE, text: { color: colors.answerCardTextSecondary } },
    // The answer card's question: body size, lighter than its options' bold labels.
    medium: { text: { fontWeight: '500' }, secondary: null, link: null, inlineCode: null },
    // Settled text beside a receipt's muted answer.
    muted: { ...DEFAULT_MARKDOWN_TONE, text: { color: colors.textMuted } },
    // Text under the heading it follows, such as an item's description under its title.
    quiet: { ...DEFAULT_MARKDOWN_TONE, text: { color: colors.textSecondary } },
    // An agent's reply in the chat: desktop's softer strong chat foreground; headings rise by weight alone.
    reply: {
      text: { color: colors.chatForegroundStrong },
      secondary: null,
      link: null,
      inlineCode: null
    },
    // Desktop's user bubble only strengthens the text; links and code keep their chat colors.
    userMessage: { ...DEFAULT_MARKDOWN_TONE, text: { color: colors.chatForegroundStrong } }
  })
)
