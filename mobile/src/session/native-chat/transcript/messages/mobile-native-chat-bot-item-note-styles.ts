import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet } from '../../../../theme/themed-styles'
import { TRANSCRIPT_TEXT_INDENT, turnLineHit } from './mobile-native-chat-message-styles'

export const mobileNativeChatBotItemNoteStyles = themedStyleSheet((colors) => ({
  row: { paddingHorizontal: spacing.lg },
  asks: { gap: spacing.lg },
  // Lines under a question sit as close as they do under a reply.
  linesUnderAsks: { marginTop: spacing.sm },
  quote: {
    marginLeft: TRANSCRIPT_TEXT_INDENT,
    marginBottom: spacing.sm,
    paddingLeft: 10,
    gap: spacing.xs,
    borderLeftWidth: 2,
    borderLeftColor: colors.separator
  },
  originChatRow: {
    marginLeft: TRANSCRIPT_TEXT_INDENT,
    alignItems: 'flex-start'
  },
  originChatLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xxs,
    maxWidth: '100%',
    ...turnLineHit
  },
  originChatText: { flexShrink: 1, color: colors.textMuted }
}))
