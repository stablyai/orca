import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'

export const mobileBotItemCommentBoxStylesSheet = themedStyleSheet((colors) => ({
  group: { marginTop: spacing.sm },
  quote: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  quoteText: { flex: 1, minWidth: 0 },
  notice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.xs,
    marginTop: spacing.xs
  },
  noticeText: { ...type.chatMeta, flex: 1, color: colors.textSecondary },
  errorText: { color: colors.statusRed }
}))
