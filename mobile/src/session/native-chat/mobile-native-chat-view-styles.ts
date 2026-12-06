import { StyleSheet } from 'react-native'
import { feedback, radii, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'

const LOAD_EARLIER_HEIGHT = 44
const RETRY_PILL_HEIGHT = 28

// The transcript's load-earlier header (another area) still reads these; the chat view's own
// styles are Paper classes on its views.
export const stylesSheet = themedStyleSheet((colors) => ({
  loadEarlier: {
    alignItems: 'center',
    justifyContent: 'center',
    height: LOAD_EARLIER_HEIGHT
  },
  loadEarlierFailed: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md
  },
  retryPill: {
    justifyContent: 'center',
    height: RETRY_PILL_HEIGHT,
    paddingHorizontal: spacing.md,
    borderRadius: radii.control,
    backgroundColor: colors.bgRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle
  },
  retryPillPressed: {
    opacity: feedback.pressedOpacity
  },
  retryPillLabel: {
    color: colors.textSecondary,
    fontSize: typography.metaSize,
    fontWeight: '600'
  },
  loadEarlierFailedText: {
    flexShrink: 1,
    color: colors.textMuted,
    fontSize: typography.metaSize,
    textAlign: 'center'
  }
}))
