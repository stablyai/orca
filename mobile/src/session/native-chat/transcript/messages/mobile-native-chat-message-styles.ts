import { StyleSheet } from 'react-native'
import { feedback, radii, spacing, type, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet } from '../../../../theme/themed-styles'

export const TEXT_SIZE = 17
export const CHAT_PROSE_SCALE = 1.25

/** Pinch-zoomed type keeps its leading, so zoomed lines never overlap. */
export function scaledType(size: number, fontScale: number, leading = 6) {
  return { fontSize: size * fontScale, lineHeight: (size + leading) * fontScale }
}
export const MONO_SIZE = 12

/** A turn line (status, tool run, thinking, live line): 32 pt tall. */
export const TURN_LINE_HEIGHT = spacing.xxl
/** A turn line's 44 pt target that still lays out at 32: 6 pt of padding pulled back by the margin. */
export const turnLineHit = {
  minHeight: TURN_LINE_HEIGHT + spacing.xsm * 2,
  marginVertical: -spacing.xsm,
  paddingVertical: spacing.xsm
} as const
/** Half the 20 pt gap a chat's turn line keeps its hairline centred in. */
export const HALF_RULE_GAP = spacing.lgx / 2
/** Every glyph line's glyph centres in this slot at the prose edge (a room's 24 pt face fills it)... */
export const TRANSCRIPT_GLYPH_SLOT = spacing.xl
/** ...and its words start this far past the edge, so every line shares one text column. */
export const TRANSCRIPT_TEXT_INDENT = TRANSCRIPT_GLYPH_SLOT + spacing.sm

export const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm
  },
  rowUser: {
    alignItems: 'flex-end'
  },
  content: {
    maxWidth: '100%',
    gap: spacing.sm
  },
  userBubble: {
    maxWidth: '88%',
    backgroundColor: colors.chatUserSurface,
    borderWidth: 1,
    borderColor: colors.chatUserBorder,
    borderRadius: radii.surface,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm
  },
  hostNotice: {
    color: colors.textMuted
  },
  reasoning: {
    opacity: 0.7,
    // Starts under the headline, on the glyph lines' text column.
    paddingLeft: TRANSCRIPT_TEXT_INDENT
  },
  // Exactly 32 pt: inside a tool run it sits flush against other lines, so a padded target would
  // take their taps.
  reasoningToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: TURN_LINE_HEIGHT
  },
  glyphSlot: {
    width: TRANSCRIPT_GLYPH_SLOT,
    alignItems: 'center',
    justifyContent: 'center'
  },
  reasoningPressed: {
    opacity: feedback.pressedOpacity
  },
  reasoningHeadline: {
    ...type.footnote,
    color: colors.textMuted,
    flexShrink: 1
  },
  reasoningCaretOpen: {
    transform: [{ rotate: '90deg' }]
  },
  reasoningBody: {
    maxHeight: 240
  },
  agentMessage: {
    paddingLeft: spacing.md,
    borderLeftWidth: 2,
    borderLeftColor: colors.borderSubtle
  },
  imageWithCaption: {
    alignItems: 'flex-end',
    gap: 4
  },
  imageCaption: {
    maxWidth: 200,
    color: colors.textMuted,
    fontSize: 11
  },
  sentFiles: {
    gap: 6,
    marginTop: 6,
    alignItems: 'flex-start'
  },
  sentFile: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    maxWidth: '100%',
    paddingVertical: 7,
    paddingHorizontal: 10,
    borderRadius: radii.control,
    backgroundColor: colors.composerControl
  },
  sentFileName: {
    flexShrink: 1,
    color: colors.textPrimary,
    fontSize: typography.metaSize
  },
  sentFileType: {
    color: colors.textMuted,
    fontSize: 11
  },
  agentAttribution: {
    color: colors.textMuted,
    fontSize: typography.metaSize
  },
  // Same gap as the tool rows' icon and sentence, between the time and its actions.
  meta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6
  },
  // 24 pt from a reply's last line to its copy and ⋯ glyphs, which sit 8 pt into their 32 pt boxes.
  metaReply: {
    marginTop: spacing.lg
  },
  // Copy's box starts 8 pt left of the prose edge, so its glyph sits on it.
  metaReplyActions: {
    flexDirection: 'row',
    alignItems: 'center',
    marginLeft: -spacing.sm
  },
  // 32 pt boxes 12 apart so their 44 pt targets meet without overlapping; -8 pt ends Copy's 16 pt glyph on the bubble's edge.
  metaActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginRight: -spacing.sm
  },
  unsentNotice: {
    maxWidth: '88%',
    marginTop: spacing.xs,
    color: colors.statusRed,
    fontSize: typography.metaSize
  },
  automationResultsCarried: {
    marginTop: spacing.xs,
    color: colors.textMuted,
    fontSize: typography.metaSize
  },
  showFull: {
    alignSelf: 'flex-start',
    paddingTop: spacing.xs
  },
  showFullText: {
    color: colors.textMuted,
    fontSize: typography.metaSize,
    fontWeight: '600'
  },
  imageRef: {
    color: colors.textSecondary,
    fontSize: TEXT_SIZE
  },
  imageThumb: {
    width: 200,
    height: 150,
    borderRadius: radii.surface,
    backgroundColor: colors.bgRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle
  }
}))
