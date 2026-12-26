import { Pressable, Text, View } from 'react-native'
import { FileText } from 'lucide-react-native'
import { nativeChatFileType } from '../../../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { concentricRadius, pressedStyle, radii, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileNativeChatOpenFile } from '../../links/mobile-native-chat-open-file-context'
import { chatMetaType, chatRowType } from '../messages/mobile-native-chat-message-styles'

/** One file a message carries, whoever sent it; without a path it only names the file. */
export function MobileNativeChatFileCard({
  name,
  path,
  fontScale
}: {
  name: string
  path?: string
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const openFile = useMobileNativeChatOpenFile()
  const open = path && openFile ? () => openFile(path) : undefined
  return (
    <Pressable
      disabled={!open}
      onPress={open}
      accessibilityRole={open ? 'button' : 'text'}
      accessibilityHint={open ? t('chat.toolSheet.openFile', 'Open file') : undefined}
      style={({ pressed }) => [styles.card, pressed && pressedStyle]}
    >
      <View style={styles.icon}>
        <FileText size={17} color={colors.textSecondary} strokeWidth={2} />
      </View>
      <View style={styles.words}>
        <Text style={[styles.name, chatRowType(fontScale)]} numberOfLines={1}>
          {name}
        </Text>
        <Text style={[styles.type, chatMetaType(fontScale)]} numberOfLines={1}>
          {nativeChatFileType(path ?? name)}
        </Text>
      </View>
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  card: {
    alignSelf: 'flex-start',
    maxWidth: 288,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.sm,
    paddingRight: spacing.lg,
    borderRadius: radii.surface,
    borderWidth: 1,
    borderColor: colors.composerBorder,
    backgroundColor: colors.composerSurface
  },
  icon: {
    width: 36,
    height: 36,
    borderRadius: concentricRadius(radii.surface, spacing.sm),
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.composerControl
  },
  words: { flexShrink: 1, minWidth: 0 },
  name: { color: colors.textPrimary },
  type: { color: colors.textMuted }
}))
