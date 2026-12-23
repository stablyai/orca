import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet } from '../../../../theme/themed-styles'
import { TRANSCRIPT_TEXT_INDENT } from './mobile-native-chat-message-styles'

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
  }
}))
