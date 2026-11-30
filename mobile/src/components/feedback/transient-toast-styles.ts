import { StyleSheet } from 'react-native'
import { spacing, radii } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'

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
  withAction: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  // A long message wraps beside its action; the action keeps its width and is never pushed off.
  message: { flexShrink: 1, color: colors.textPrimary, fontSize: 13, fontWeight: '600' },
  actionPress: { flexShrink: 0 },
  action: { color: colors.textSecondary, fontSize: 13, fontWeight: '600' },
  actionPressed: { opacity: 0.6 }
}))
