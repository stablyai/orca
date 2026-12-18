import { Text, View } from 'react-native'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { spacing, typography } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { MobileClaudeRemoteControlIcon } from './MobileClaudeRemoteControlIcon'

/** Under a prompt the person sent from Claude's own apps, which Orca saw only as Claude's echo. */
export function MobileNativeChatSentViaRemoteControl(): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <View style={styles.row} testID="native-chat-sent-via-remote-control">
      <MobileClaudeRemoteControlIcon size={12} surface="chat" />
      <Text style={styles.text}>{t('chat.remoteControl.sentFrom', 'Sent via Remote Control')}</Text>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-end',
    gap: spacing.sm,
    paddingTop: spacing.xs
  },
  text: {
    color: colors.textMuted,
    fontSize: typography.metaSize
  }
}))
