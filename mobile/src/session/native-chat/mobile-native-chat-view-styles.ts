import { StyleSheet } from 'react-native'
import { glassSurface } from '../../components/glass/glass-surface'
import { feedback, radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'

const FLOATING_CONTROLS_BOTTOM = spacing.md
const LOAD_EARLIER_HEIGHT = 44
const RETRY_PILL_HEIGHT = 36

export const stylesSheet = themedStyleSheet((colors, scheme) => ({
  // The chat's ground, for where its column has ridden up with the keyboard.
  gestureRoot: { flex: 1, backgroundColor: colors.chatCanvas },
  root: {
    flex: 1,
    backgroundColor: colors.chatCanvas
  },
  inputLockStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.xs
  },
  inputLockStatus: {
    ...type.chatMeta,
    flexShrink: 1,
    color: colors.textSecondary
  },
  startFailure: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.xs
  },
  sendError: {
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.xs
  },
  sendErrorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  sendErrorText: {
    ...type.chatMeta,
    flexShrink: 1,
    color: colors.statusRed,
    fontWeight: '600'
  },
  floatingControls: {
    position: 'absolute',
    right: spacing.md,
    bottom: FLOATING_CONTROLS_BOTTOM,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  floatingControlsInRail: { display: 'none' },
  listWrap: {
    flex: 1,
    position: 'relative'
  },
  listFill: { flex: 1 },
  // Clear of the edge fades at either end.
  listContent: {
    paddingTop: spacing.lg,
    paddingBottom: spacing.xl,
    flexGrow: 1
  },
  fab: {
    width: 38,
    height: 38,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    ...glassSurface('control', scheme, {
      backgroundColor: colors.bgRaised,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.borderSubtle
    })
  },
  loadEarlier: {
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: LOAD_EARLIER_HEIGHT
  },
  // Large text puts Try Again under the sentence.
  loadEarlierFailed: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md
  },
  retryPill: {
    justifyContent: 'center',
    minHeight: RETRY_PILL_HEIGHT,
    paddingVertical: spacing.xxs,
    paddingHorizontal: spacing.md,
    borderRadius: radii.button,
    backgroundColor: colors.translucentFill
  },
  retryPillPressed: {
    opacity: feedback.pressedOpacity
  },
  agentNoticeActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.xs
  },
  primaryPill: {
    backgroundColor: colors.surfaceBright,
    borderColor: colors.surfaceBright
  },
  primaryPillLabel: {
    color: colors.bgBase
  },
  pillDisabled: {
    opacity: 0.5
  },
  retryPillLabel: {
    ...type.chatMeta,
    color: colors.textSecondary,
    fontWeight: '600'
  },
  loadEarlierFailedText: {
    ...type.chatMeta,
    flexShrink: 1,
    color: colors.textMuted,
    textAlign: 'center'
  }
}))
