import { StyleSheet } from 'react-native'
import { feedback, spacing, radii } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'

const ACTION_TARGET = 44
// The action label's line box (13 pt text).
const ACTION_LINE = 18

export const transientToastStylesSheet = themedStyleSheet((colors) => ({
  toast: {
    position: 'absolute',
    bottom: spacing.lg,
    alignSelf: 'center',
    left: 0,
    right: 0,
    // A message longer than one line keeps clear of the screen edges.
    paddingHorizontal: spacing.lg,
    alignItems: 'center'
  },
  toastText: {
    backgroundColor: colors.bgRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    color: colors.textPrimary,
    fontSize: 13,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radii.surface,
    overflow: 'hidden'
  },
  // Not clipped: the action's target is taller than the toast.
  withAction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    overflow: 'visible'
  },
  // A long message wraps beside its action; the action keeps its width and is never pushed off.
  message: { flexShrink: 1, color: colors.textPrimary, fontSize: 13, fontWeight: '600' },
  // A 44 pt target that doesn't grow the toast: the page ignores hitSlop, so it is real padding.
  actionPress: {
    flexShrink: 0,
    minHeight: ACTION_TARGET,
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
    marginVertical: -(ACTION_TARGET - ACTION_LINE) / 2,
    marginHorizontal: -spacing.sm
  },
  action: { color: colors.textSecondary, fontSize: 13, fontWeight: '600' },
  actionPressed: { opacity: feedback.pressedOpacity }
}))
