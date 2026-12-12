import { StyleSheet } from 'react-native'
import { radii, spacing, typography } from '../../../../theme/mobile-theme'
import { TRANSCRIPT_TEXT_INDENT } from '../messages/mobile-native-chat-message-styles'
import { themedStyleSheet } from '../../../../theme/themed-styles'

export const mobileNativeChatNoticeStylesSheet = themedStyleSheet((colors) => ({
  dividerLink: { textDecorationLine: 'underline' },
  onTextColumn: { marginLeft: TRANSCRIPT_TEXT_INDENT },
  commandOutput: {
    marginLeft: TRANSCRIPT_TEXT_INDENT,
    color: colors.textPrimary,
    fontFamily: typography.monoFamily
  },
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    borderRadius: radii.surface,
    backgroundColor: colors.chatPanel,
    padding: spacing.md,
    gap: spacing.sm
  },
  planTitle: {
    color: colors.textPrimary,
    fontSize: typography.bodySize,
    fontWeight: '600'
  },
  toneCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm
  },
  toneIcon: {
    marginTop: 2
  },
  line: {
    color: colors.textPrimary
  },
  toneText: {
    flex: 1
  },
  action: {
    alignSelf: 'flex-start',
    marginTop: spacing.sm
  }
}))
