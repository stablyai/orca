import { StyleSheet } from 'react-native'
import { radii, spacing, typography } from '../../../../theme/mobile-theme'
import {
  COMPOSER_INSET_TOP,
  COMPOSER_TUCK
} from '../../composer/field/mobile-native-chat-composer-styles'
import { themedStyleSheet } from '../../../../theme/themed-styles'

// Keep 44pt targets inside the parent row because Android drops outside touches.
const MIN_TOUCH_TARGET = 44
const HEADER_HEIGHT = spacing.xl + spacing.sm
const META_LINE_HEIGHT = typography.metaSize + spacing.xs
const QUEUE_BOX_RADIUS = 20
const ROW_MIN_HEIGHT = 52
const STEER_PILL_HEIGHT = 32
/** The queue card's header, as tall as the other strips above the composer. */
const QUEUE_HEADER_HEIGHT = 36
/** Send and ⋯ each own a 44pt column at the card's right edge; the header's fold chevron takes the
 *  same column as ⋯, so their centers line up. */
export const QUEUE_ICON_COLUMN = MIN_TOUCH_TARGET
export const QUEUE_ICON_SIZE = 16
/** The visible circle a lit Send fills, centered in its column; hitSlop carries it to 44pt in the row. */
const SEND_CIRCLE = 32
export const QUEUE_SEND_HIT_SLOP = (QUEUE_ICON_COLUMN - SEND_CIRCLE) / 2

export const queuedMessageStylesSheet = themedStyleSheet((colors) => ({
  // The queue card: its own surface above the composer, on the composer's 16pt edges.
  queueList: {
    marginHorizontal: spacing.lg,
    marginTop: spacing.xs,
    // With the composer's own top inset, an 8pt gap.
    marginBottom: spacing.sm - COMPOSER_INSET_TOP
  },
  queueBox: {
    backgroundColor: colors.bgRaised,
    borderRadius: radii.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.composerBorder,
    overflow: 'hidden'
  },
  // A tab docked under the composer (goal, MCP servers, quotes).
  box: {
    paddingBottom: COMPOSER_TUCK,
    backgroundColor: colors.chatPanel,
    borderTopLeftRadius: radii.surface,
    borderTopRightRadius: radii.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: 0,
    borderColor: colors.composerBorder,
    overflow: 'hidden'
  },
  // A box docked inside the composer's own inset (goal, MCP servers): as wide as the queue, tucked under it.
  composerTab: {
    marginHorizontal: spacing.xs,
    marginBottom: -COMPOSER_TUCK
  },
  // Full editors and menus scroll above the ordinary composer instead of tucking under it.
  inlineList: { flexShrink: 1, minHeight: 0 },
  inlineBox: { flexShrink: 1, minHeight: 0 },
  // Above a prompt card: a closed box of its own, matching the card's surface and inset.
  closedList: { marginHorizontal: spacing.lg, marginTop: 0, marginBottom: 6 },
  closedBox: {
    backgroundColor: colors.composerSurface,
    // Every corner: the tucked box's own top corners would outrank a plain borderRadius.
    borderTopLeftRadius: QUEUE_BOX_RADIUS,
    borderTopRightRadius: QUEUE_BOX_RADIUS,
    borderBottomLeftRadius: QUEUE_BOX_RADIUS,
    borderBottomRightRadius: QUEUE_BOX_RADIUS,
    borderBottomWidth: StyleSheet.hairlineWidth
  },
  header: {
    minHeight: QUEUE_HEADER_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center'
  },
  headerFold: {
    flex: 1,
    minWidth: 0,
    minHeight: QUEUE_HEADER_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingLeft: spacing.md
  },
  foldChevron: {
    width: QUEUE_ICON_COLUMN,
    minHeight: QUEUE_HEADER_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center'
  },
  // Wrap header actions onto their own lines at large text sizes.
  headerActionsLine: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: spacing.xs,
    paddingHorizontal: spacing.xs
  },
  headerLabels: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs
  },
  headerPaused: {
    backgroundColor: colors.bgRaised
  },
  headerLabel: {
    color: colors.textSecondary,
    fontSize: typography.metaSize,
    lineHeight: META_LINE_HEIGHT,
    fontWeight: '600',
    paddingVertical: spacing.sm,
    flexShrink: 0
  },
  headerNotice: {
    color: colors.textMuted,
    fontSize: typography.metaSize,
    lineHeight: META_LINE_HEIGHT,
    paddingHorizontal: spacing.md,
    paddingTop: 0,
    paddingBottom: spacing.xs
  },
  headerLabelPaused: {
    color: colors.textPrimary,
    fontWeight: '500'
  },
  headerCount: {
    color: colors.textMuted,
    fontSize: typography.metaSize,
    lineHeight: META_LINE_HEIGHT,
    paddingVertical: spacing.sm,
    fontVariant: ['tabular-nums'],
    flexShrink: 0
  },
  // minHeight, not height: rows grow with the system text size instead of clipping.
  headerAction: {
    minHeight: HEADER_HEIGHT,
    minWidth: MIN_TOUCH_TARGET,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.control
  },
  card: {
    minHeight: MIN_TOUCH_TARGET
  },
  // The icons own the right inset: ⋯ ends at the card's edge, in the chevron's column.
  row: {
    minHeight: ROW_MIN_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingVertical: spacing.sm,
    paddingLeft: spacing.md
  },
  iconColumns: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 0
  },
  // A plain paper plane: no label, no pill; a lit one fills its circle like the composer's primary.
  sendButton: {
    width: SEND_CIRCLE,
    height: SEND_CIRCLE,
    marginHorizontal: QUEUE_SEND_HIT_SLOP,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.pill
  },
  // The grip takes the leading inset, so the row starts at its edge.
  rowWithHandle: {
    paddingLeft: 0,
    gap: 6
  },
  // Matches DragReorderRow's plain grip footprint (18pt icon + 2 * spacing.xs) so text stays at 32pt.
  gripSpacer: {
    width: 18 + spacing.xs * 2,
    flexShrink: 0,
    pointerEvents: 'none'
  },
  divided: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.composerBorder
  },
  textColumn: {
    flex: 1,
    minWidth: 0,
    gap: 2
  },
  metaLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minWidth: 0
  },
  metaText: {
    color: colors.textSecondary,
    fontSize: typography.metaSize,
    lineHeight: META_LINE_HEIGHT,
    flexShrink: 1
  },
  metaFixed: {
    flexShrink: 0
  },
  metaSenders: {
    flexShrink: 1,
    minWidth: 0
  },
  bodyText: {
    color: colors.textPrimary,
    fontSize: typography.bodySize,
    lineHeight: typography.bodySize + 5
  },
  expandedBody: {
    paddingLeft: spacing.md,
    paddingRight: spacing.md,
    paddingBottom: spacing.sm
  },
  caption: {
    color: colors.textSecondary,
    fontSize: typography.metaSize,
    flexShrink: 1
  },
  editorHeading: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.xs
  },
  captionReturned: {
    color: colors.statusRed
  },
  // 32pt tall to sit light in the row; hitSlop carries it to 44pt inside the row's own height.
  steerPill: {
    minHeight: STEER_PILL_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    paddingHorizontal: 11,
    borderRadius: radii.pill,
    // Translucent, so it still reads on the queue box's chatPanel, which dark lifts to cardPillFill's grey.
    backgroundColor: colors.translucentFill,
    flexShrink: 0
  },
  steerLabel: {
    color: colors.textPrimary,
    fontSize: 13,
    fontWeight: '600'
  },
  moreButton: {
    width: MIN_TOUCH_TARGET,
    minHeight: MIN_TOUCH_TARGET,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.pill,
    flexShrink: 0
  },
  actionLabel: {
    color: colors.textPrimary,
    fontSize: typography.metaSize,
    fontWeight: '500'
  },
  pressed: {
    backgroundColor: colors.translucentFill
  },
  // The head card the composer's Steer queued would send; translucent so its Steer pill still shows.
  lit: {
    backgroundColor: colors.translucentFill
  },
  // The lit row's Send fills like the composer's primary (orca #40820).
  litAction: {
    backgroundColor: colors.surfaceBright
  }
}))
