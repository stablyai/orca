import { spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet } from '../../../../theme/themed-styles'

export const codemodeStyleSheet = themedStyleSheet((colors) => ({
  calls: {
    gap: spacing.xs
  },
  callRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6
  },
  callStatus: {
    width: 12,
    textAlign: 'center',
    color: colors.textMuted
  },
  callBody: {
    flex: 1,
    minWidth: 0
  },
  callArgs: {
    color: colors.textMuted,
    fontFamily: typography.monoFamily
  },
  callDuration: {
    marginLeft: 'auto',
    color: colors.textMuted,
    fontVariant: ['tabular-nums']
  }
}))
