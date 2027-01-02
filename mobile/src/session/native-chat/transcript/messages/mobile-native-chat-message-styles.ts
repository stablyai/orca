import { StyleSheet } from 'react-native'
import { chatReadingSize } from '../../../../theme/chat-reading-size'
import { feedback, radii, spacing, type, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet } from '../../../../theme/themed-styles'

/** Pinch-zoomed type keeps its leading, so zoomed lines never overlap. */
export function scaledType(size: number, fontScale: number, leading = 6) {
  return { fontSize: size * fontScale, lineHeight: (size + leading) * fontScale }
}
/** Code, at the captions' size. */
export const MONO_SIZE = type.chatMeta.fontSize

function scaledRole({ fontSize, lineHeight }: { fontSize: number; lineHeight: number }) {
  return (fontScale: number) => scaledType(fontSize, fontScale, lineHeight - fontSize)
}
/** A status row's words: updates, mail, tools, thinking and the working line. */
export function chatRowType(fontScale: number) {
  const { row, rowLeading } = chatReadingSize()
  return scaledType(row, fontScale, rowLeading - row)
}
/** Times and captions beside those words. */
export const chatMetaType = scaledRole(type.chatMeta)
/** An attached image's box, held while it loads. */
export const CHAT_IMAGE_ASPECT_RATIO = 4 / 3
/** Larger text drops previews, which would cut to stubs. */
export const PREVIEW_MAX_SCALE = 1.5

/** A turn line (status, tool run, thinking, live line): 32 pt tall. */
export const TURN_LINE_HEIGHT = spacing.xxl
/** A turn line's 44 pt target that still lays out at 32: 6 pt of padding pulled back by the margin. */
export const turnLineHit = {
  minHeight: TURN_LINE_HEIGHT + spacing.xsm * 2,
  marginVertical: -spacing.xsm,
  paddingVertical: spacing.xsm
} as const
/** The same for a bare 20 pt line, which still lays out at 20. */
export const noticeLineHit = {
  minHeight: 44,
  justifyContent: 'center',
  paddingVertical: spacing.md,
  marginVertical: -spacing.md
} as const
/** Every glyph line's glyph fills this slot on the prose edge, so glyphs and prose share one rail... */
export const TRANSCRIPT_GLYPH_SLOT = spacing.lg
/** ...and its words start this far past the edge, so every line shares one text column. */
export const TRANSCRIPT_TEXT_INDENT = TRANSCRIPT_GLYPH_SLOT + spacing.sm
/** Every disclosure chevron on a transcript line, after its words. */
export const TRANSCRIPT_CHEVRON_SIZE = 14

/** Scales a transcript glyph with text zoom without crossing the glyph column. */
export function scaledTranscriptGlyphSize(fontScale: number, size = 16): number {
  return Math.min(TRANSCRIPT_GLYPH_SLOT, Math.round(size * fontScale))
}

export const stylesSheet = themedStyleSheet((colors) => ({
  // No space above or below: the list sets the gap between rows (mobile-native-chat-row-gaps).
  row: {
    paddingHorizontal: spacing.lg
  },
  rowUser: {
    alignItems: 'flex-end'
  },
  // The turn line brings its own inset, so inside a row it steps back out of the row's.
  statusWithin: { marginHorizontal: -spacing.lg },
  content: {
    maxWidth: '100%'
  },
  // What leads a row: the agent's runs of words sit a paragraph apart, a bubble's images and text closer.
  lead: { gap: spacing.md },
  leadUser: { gap: spacing.sm },
  // The fill alone sets it apart; a one-line message reads as a pill.
  userBubble: {
    maxWidth: '85%',
    backgroundColor: colors.chatUserSurface,
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 10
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
    gap: TRANSCRIPT_TEXT_INDENT - TRANSCRIPT_GLYPH_SLOT,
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
    color: colors.textSecondary,
    flexShrink: 1
  },
  reasoningCaretOpen: {
    transform: [{ rotate: '90deg' }]
  },
  // Every disclosure chevron sits at its row's end, past the words.
  rowEnd: {
    marginLeft: 'auto'
  },
  reasoningBody: {
    maxHeight: 240
  },
  agentMessage: {
    paddingLeft: spacing.md,
    borderLeftWidth: 2,
    borderLeftColor: colors.borderSubtle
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
  // Read by screen readers, takes no room on screen: 1 pt, since a zero-size element may be skipped.
  screenReaderOnly: {
    position: 'absolute',
    width: 1,
    height: 1,
    overflow: 'hidden'
  },
  metaActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
    marginTop: spacing.sm
  },
  unsentNotice: {
    maxWidth: '88%',
    marginTop: spacing.xs,
    color: colors.statusRed
  },
  showFull: {
    alignSelf: 'flex-start',
    paddingTop: spacing.xs
  },
  showFullText: {
    color: colors.textMuted,
    fontWeight: '600'
  },
  imageRef: {
    color: colors.textSecondary,
    fontSize: chatReadingSize().body
  },
  imageStack: {
    gap: spacing.sm
  },
  imageGrid: {
    width: 228,
    maxWidth: '100%',
    gap: spacing.xs
  },
  imageGridRow: {
    flexDirection: 'row',
    gap: spacing.xs
  },
  imageGridCell: {
    flex: 1
  },
  imageGridPress: {
    width: '100%'
  },
  imageThumb: {
    width: 200,
    maxWidth: '100%',
    aspectRatio: CHAT_IMAGE_ASPECT_RATIO,
    borderRadius: radii.surface,
    overflow: 'hidden',
    backgroundColor: colors.bgRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle
  },
  imageGridThumb: {
    width: '100%',
    aspectRatio: 1,
    borderRadius: radii.surface,
    overflow: 'hidden',
    backgroundColor: colors.bgRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle
  },
  imageGridFallback: {
    width: '100%',
    aspectRatio: 1,
    borderRadius: radii.surface,
    backgroundColor: colors.bgRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    padding: spacing.xs,
    alignItems: 'center',
    justifyContent: 'center'
  },
  imageGridFallbackText: {
    color: colors.textMuted,
    textAlign: 'center'
  },
  imageRetry: {
    color: colors.textMuted,
    fontSize: typography.metaSize
  }
}))
