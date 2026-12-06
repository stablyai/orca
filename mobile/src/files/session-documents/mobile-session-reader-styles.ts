import { spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'

export const mobileSessionReaderStylesSheet = themedStyleSheet((colors) => ({
  diffLineBlock: {
    marginBottom: spacing.xs
  },
  diffLine: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    borderLeftWidth: 2,
    borderLeftColor: 'transparent',
    paddingRight: spacing.sm
  },
  diffLineAdded: {
    backgroundColor: colors.diffAddedBg,
    borderLeftColor: colors.gitDecorationAdded
  },
  diffLineDeleted: {
    backgroundColor: colors.diffDeletedBg,
    borderLeftColor: colors.gitDecorationDeleted
  },
  diffGutter: {
    width: 42,
    paddingRight: spacing.sm,
    textAlign: 'right',
    color: colors.textMuted,
    fontSize: typography.metaSize,
    lineHeight: 22,
    fontFamily: typography.monoFamily
  },
  diffText: {
    flex: 1,
    color: colors.textPrimary,
    fontSize: typography.bodySize,
    lineHeight: 22,
    fontFamily: typography.monoFamily
  },
  diffPrefix: {
    color: colors.textMuted
  },
  diffPrefixAdded: {
    color: colors.gitDecorationAdded
  },
  diffPrefixDeleted: {
    color: colors.gitDecorationDeleted
  }
}))
