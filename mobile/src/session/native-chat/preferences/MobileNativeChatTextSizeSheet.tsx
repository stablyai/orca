import { useEffect } from 'react'
import { Text, View } from 'react-native'
import { BottomDrawer } from '../../../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import {
  NativeChatTextSizeSlider,
  nativeChatTextSizeLabel
} from '../../../settings/native-chat-text-controls'
import { spacing, type } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import {
  defaultNativeChatTextSettings,
  previewNativeChatTextSize,
  saveNativeChatTextSizePreview,
  updateNativeChatTextSettings,
  useNativeChatTextSettings
} from './native-chat-text-settings'

/** Sizes the chat's text with the chat itself in view: it stays undimmed above and follows every step. */
export function MobileNativeChatTextSizeSheet({
  visible,
  onClose
}: {
  visible: boolean
  onClose: () => void
}) {
  return (
    <BottomDrawer visible={visible} onClose={onClose} dimsBackground={false} dragContentToDismiss>
      <TextSizeControls />
    </BottomDrawer>
  )
}

function TextSizeControls() {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { size } = useNativeChatTextSettings()
  const standard = defaultNativeChatTextSettings().size
  const save = (next: number) => void updateNativeChatTextSettings({ size: next })
  useEffect(() => saveNativeChatTextSizePreview, [])
  return (
    <View testID="chat-text-size-sheet">
      <SheetHeader
        title={t('settings.nativeChatText.size', 'Text size')}
        subtitle={nativeChatTextSizeLabel(size, t)}
        trailing={{
          label: t('settings.nativeChatText.sizeReset', 'Reset'),
          disabled: size === standard,
          onPress: () => save(standard)
        }}
      />
      <NativeChatTextSizeSlider
        size={size}
        onValueChange={previewNativeChatTextSize}
        onSlidingComplete={save}
      />
      <Text style={styles.note}>
        {t('settings.nativeChatText.sizeEverywhere', 'Applies to all your chats.')}
      </Text>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  note: {
    ...type.chatMeta,
    color: colors.textSecondary,
    textAlign: 'center',
    paddingTop: spacing.xs,
    paddingBottom: spacing.sm
  }
}))
