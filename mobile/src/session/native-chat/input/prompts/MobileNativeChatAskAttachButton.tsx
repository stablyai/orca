import { useState } from 'react'
import { ActivityIndicator, Keyboard, Pressable } from 'react-native'
import { Paperclip } from 'lucide-react-native'
import { ActionSheetModal } from '../../../../components/sheets/ActionSheetModal'
import { COMPOSER_CONTROL_HIT_SLOP } from '../../../../components/composer-input/composer-input-styles'
import { pressedStyle } from '../../../../theme/mobile-theme'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { mobileNativeChatAttachActions } from '../../composer/attachments/mobile-native-chat-attach-actions'

/** The answer box's paperclip: Photos or Files, as the composer's + offers them; photos alone open at once. */
export function MobileNativeChatAskAttachButton({
  onPhotos,
  onFiles,
  uploading,
  disabled
}: {
  onPhotos: () => void
  onFiles: (() => void) | undefined
  uploading: boolean
  disabled: boolean
}): React.JSX.Element {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const [open, setOpen] = useState(false)
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          onFiles
            ? t('chat.ask.attach', 'Attach files')
            : t('chat.composer.attachImage', 'Attach image')
        }
        hitSlop={COMPOSER_CONTROL_HIT_SLOP}
        disabled={disabled}
        onPress={() => {
          Keyboard.dismiss()
          if (onFiles) {
            setOpen(true)
          } else {
            onPhotos()
          }
        }}
        style={({ pressed }) => [
          { padding: 4, opacity: disabled ? 0.4 : 1 },
          pressed && pressedStyle
        ]}
      >
        {uploading ? (
          <ActivityIndicator size="small" color={colors.textSecondary} />
        ) : (
          <Paperclip size={18} color={colors.textSecondary} />
        )}
      </Pressable>
      <ActionSheetModal
        visible={open}
        actions={mobileNativeChatAttachActions({ onPhotos, onFiles, t })}
        onClose={() => setOpen(false)}
      />
    </>
  )
}
