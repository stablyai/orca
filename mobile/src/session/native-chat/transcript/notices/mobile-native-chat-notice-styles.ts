import { StyleSheet } from 'react-native'
import { radii, spacing, typography } from '../../../../theme/mobile-theme'
import {
  TRANSCRIPT_GLYPH_SLOT,
  TRANSCRIPT_TEXT_INDENT
} from '../messages/mobile-native-chat-message-styles'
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
    gap: TRANSCRIPT_TEXT_INDENT - TRANSCRIPT_GLYPH_SLOT
  },
  // 4 + the 20 pt icon slot + 6 keeps the fill on the page margin and its words on the text column.
  toneFill: {
    paddingLeft: spacing.xs - StyleSheet.hairlineWidth,
    gap: spacing.xsm
  },
  toneIcon: {
    width: TRANSCRIPT_GLYPH_SLOT,
    alignItems: 'center',
    marginTop: 3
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
  },
  statusLine: {
    marginTop: spacing.xs
  }
}))
