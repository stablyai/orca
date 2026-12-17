import { StyleSheet } from 'react-native'
import { radii, spacing, type as typeRoles, typography } from '../../../../theme/mobile-theme'
import {
  chatMetaType,
  chatRowType,
  TRANSCRIPT_GLYPH_SLOT,
  TRANSCRIPT_TEXT_INDENT,
  TURN_LINE_HEIGHT,
  turnLineHit
} from '../messages/mobile-native-chat-message-styles'
import { themedStyleSheet } from '../../../../theme/themed-styles'

/** Tool lines read as the chat's update rows: 14/20 words and marks, 13/18 code. */
export function toolType(fontScale: number) {
  return {
    row: chatRowType(fontScale),
    code: chatMetaType(fontScale),
    meta: chatRowType(fontScale)
  }
}

/** One tool line's height: a 20 pt line with 6 pt above and below. */
export const TOOL_ROW_HEIGHT = TURN_LINE_HEIGHT

/** A tool line's glyph, centred in the transcript's glyph slot. */
export const TOOL_GLYPH_SIZE = 16

const DIFF_GUTTER_PADDING_RIGHT = 6
const DIFF_GUTTER_CHAR_WIDTH_RATIO = 0.62

/** Border-box gutter width: every gutter column, spare one included, plus paddingRight on top. */
export function diffGutterWidth(gutterChars: number, fontSize: number): number {
  return (
    Math.ceil(gutterChars * fontSize * DIFF_GUTTER_CHAR_WIDTH_RATIO) + DIFF_GUTTER_PADDING_RIGHT
  )
}

export const toolStylesSheet = themedStyleSheet((colors) => ({
  run: {},
  viewedImages: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.xs,
    marginLeft: TRANSCRIPT_TEXT_INDENT
  },
  // 32 pt like the reasoning toggle and live line: dense, with the whole width as the target.
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xsm,
    ...turnLineHit
  },
  // With the header's 6 pt gap, words start on the text column.
  glyphSlot: {
    width: TRANSCRIPT_GLYPH_SLOT,
    marginRight: TRANSCRIPT_TEXT_INDENT - TRANSCRIPT_GLYPH_SLOT - spacing.xsm,
    alignItems: 'center',
    justifyContent: 'center'
  },
  headerSentence: {
    flexShrink: 1,
    color: colors.textMuted
  },
  // The step running now reads a shade brighter than a settled run's sentence.
  headerSentenceLive: {
    color: colors.textSecondary
  },
  headerMarks: {
    flexShrink: 0
  },
  // Flat runs skip the header, so keep the interrupted-step count aligned on the text column.
  flatInterrupted: {
    paddingLeft: TRANSCRIPT_TEXT_INDENT,
    paddingTop: spacing.xs
  },
  // The rule runs down the middle of the header's glyph slot; member glyphs start on the words' column.
  members: {
    marginLeft: TRANSCRIPT_GLYPH_SLOT / 2,
    marginTop: 2,
    paddingLeft: TRANSCRIPT_TEXT_INDENT - TRANSCRIPT_GLYPH_SLOT / 2 - StyleSheet.hairlineWidth,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderLeftColor: colors.borderSubtle
  },
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: TRANSCRIPT_TEXT_INDENT - TRANSCRIPT_GLYPH_SLOT,
    minHeight: TOOL_ROW_HEIGHT
  },
  iconSlot: {
    width: TRANSCRIPT_GLYPH_SLOT,
    alignItems: 'center',
    justifyContent: 'center'
  },
  lineWord: {
    flexShrink: 0,
    color: colors.textMuted
  },
  lineName: {
    flexShrink: 0,
    maxWidth: '60%'
  },
  // A step's words sit a shade under the agent's prose, so the answer leads the screen.
  lineTarget: {
    flexShrink: 1,
    color: colors.textSecondary
  },
  // A command shown for want of a description: the code face, muted, so words outrank it.
  lineCommand: {
    fontFamily: typeRoles.code.fontFamily,
    color: colors.textSecondary
  },
  // A failed step's last output line, under its words.
  failureLine: {
    marginTop: -spacing.xs,
    paddingBottom: spacing.xs,
    paddingLeft: TRANSCRIPT_TEXT_INDENT,
    color: colors.statusRed,
    fontFamily: typeRoles.code.fontFamily
  },
  lineLink: {
    textDecorationLine: 'underline'
  },
  lineTrailing: {
    marginLeft: 'auto',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingLeft: spacing.sm
  },
  lineMeta: {
    color: colors.textMuted,
    fontVariant: ['tabular-nums']
  },
  caretOpen: {
    transform: [{ rotate: '90deg' }]
  },
  // Every disclosure chevron sits at its row's end, past the words.
  rowEnd: {
    marginLeft: 'auto'
  },
  // An edit's +/− counts, pushed into the right column.
  counts: {
    marginLeft: 'auto'
  },
  detail: {
    marginLeft: TRANSCRIPT_TEXT_INDENT,
    paddingVertical: spacing.xs,
    gap: 6
  },
  detailInSheet: {
    marginLeft: 0,
    paddingHorizontal: spacing.lg
  },
  // "Command" and "Output" over their boxes in a step's sheet.
  sheetSection: {
    color: colors.textMuted,
    marginTop: spacing.sm
  },
  codeBox: {
    borderRadius: radii.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.chatPanel,
    padding: spacing.sm
  },
  // Bound long output to a scroll box so it cannot fill the transcript.
  codeScroll: {
    maxHeight: 256,
    flexGrow: 0
  },
  codeText: {
    color: colors.textPrimary,
    fontFamily: typography.monoFamily
  },
  searchResults: {
    gap: 2
  },
  searchHit: {
    textDecorationLine: 'underline'
  },
  searchUrl: {
    color: colors.textMuted,
    textDecorationLine: 'none'
  },
  taskCard: {
    gap: spacing.xs,
    paddingVertical: spacing.xs
  },
  taskHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6
  },
  taskTitle: {
    fontWeight: '500'
  },
  taskList: {
    gap: spacing.xs,
    paddingVertical: spacing.xs
  },
  taskRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6
  },
  taskIcon: {
    justifyContent: 'center'
  },
  taskText: {
    flexShrink: 1,
    color: colors.textMuted
  },
  taskActive: {
    color: colors.textPrimary,
    fontWeight: '500'
  },
  taskDisclosure: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingVertical: 2
  },
  errorText: {
    color: colors.statusRed
  },
  diffAdd: {
    color: colors.chatDiffAdded,
    backgroundColor: colors.diffAddedBg
  },
  diffDel: {
    color: colors.chatDiffRemoved,
    backgroundColor: colors.diffDeletedBg
  },
  diffMeta: {
    color: colors.textMuted
  },
  // An edit's line keeps the run's 32 pt rhythm.
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  cardToggle: {
    flex: 1,
    minWidth: 0
  },
  shrinkable: {
    flexShrink: 1
  },
  struck: {
    textDecorationLine: 'line-through'
  },
  countAdded: {
    color: colors.gitDecorationAdded
  },
  countRemoved: {
    color: colors.gitDecorationDeleted
  },
  // The list's 8 pt between a row and its card; the coloured lines run to the card's edges on every side.
  diffBody: {
    marginLeft: TRANSCRIPT_TEXT_INDENT,
    marginTop: spacing.sm,
    marginBottom: spacing.sm,
    maxHeight: 288,
    flexGrow: 0,
    paddingHorizontal: 0,
    paddingVertical: 0,
    overflow: 'hidden'
  },
  diffRow: {
    flexDirection: 'row',
    alignItems: 'flex-start'
  },
  diffAddGround: {
    backgroundColor: colors.diffAddedBg
  },
  diffDelGround: {
    backgroundColor: colors.diffDeletedBg
  },
  diffGutter: {
    flexShrink: 0,
    paddingRight: DIFF_GUTTER_PADDING_RIGHT,
    textAlign: 'right',
    color: colors.textMuted,
    fontVariant: ['tabular-nums']
  },
  diffAddGutter: {
    backgroundColor: colors.diffAddedGutter
  },
  diffDelGutter: {
    backgroundColor: colors.diffDeletedGutter
  },
  diffSign: {
    flexShrink: 0,
    width: 14,
    textAlign: 'center'
  },
  diffAddText: {
    color: colors.chatDiffAdded
  },
  diffDelText: {
    color: colors.chatDiffRemoved
  },
  diffAddWord: {
    backgroundColor: colors.diffAddedGutter
  },
  diffDelWord: {
    backgroundColor: colors.diffDeletedGutter
  },
  diffText: {
    flex: 1,
    minWidth: 0,
    paddingRight: spacing.sm
  },
  diffGap: {
    textAlign: 'center',
    color: colors.textMuted,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle
  }
}))
