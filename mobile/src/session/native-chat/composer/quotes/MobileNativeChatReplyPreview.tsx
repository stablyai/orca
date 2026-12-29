import { Pressable, Text, View } from 'react-native'
import { Reply, X } from 'lucide-react-native'
import type { MobileNativeChatComposerReply } from '../mobile-native-chat-composer-props'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing, typography, pressedStyle } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

export function MobileNativeChatReplyPreview({
  target,
  clear
}: MobileNativeChatComposerReply): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <View style={styles.strip}>
      <Reply size={16} color={colors.textSecondary} />
      <View style={styles.details}>
        <Text numberOfLines={1} style={styles.title}>
          {target.author === 'user'
            ? t('components.native-chat.reply.replyingToYouLabel', 'Replying to your message')
            : t('components.native-chat.reply.replyingToLabel', 'Replying to {{name}}', {
                name: target.agentLabel
              })}
        </Text>
        <Text style={styles.excerpt} numberOfLines={2}>
          {target.excerpt.replace(/\s+/g, ' ')}
        </Text>
      </View>
      <Pressable
        onPress={clear}
        accessibilityRole="button"
        accessibilityLabel={t('components.native-chat.reply.cancel', 'Cancel reply')}
        style={({ pressed }) => [styles.cancel, pressed && pressedStyle]}
      >
        <X size={18} color={colors.textSecondary} />
      </Pressable>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  strip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: spacing.md,
    marginBottom: spacing.xs
  },
  details: { flex: 1, minWidth: 0 },
  title: { color: colors.textPrimary, fontSize: typography.metaSize, fontWeight: '600' },
  excerpt: { color: colors.textSecondary, fontSize: typography.metaSize },
  cancel: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }
}))
