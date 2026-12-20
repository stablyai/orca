import { feedback, radii, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'
export const stylesSheet = themedStyleSheet((colors) => ({
  unseen: {
    width: 6,
    height: 6,
    borderRadius: radii.pill,
    backgroundColor: colors.textPrimary
  },
  fresh: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  freshText: { fontSize: typography.metaSize, color: colors.textPrimary },
  fill: { flexGrow: 1 },
  dimmed: { opacity: feedback.disabledOpacity },
  failed: { marginBottom: spacing.sm }
}))
