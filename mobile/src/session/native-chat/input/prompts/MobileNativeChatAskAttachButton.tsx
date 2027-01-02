import { useState } from 'react'
import {
  ActivityIndicator,
  Keyboard,
  Pressable,
  type PressableStateCallbackType
} from 'react-native'
import { Camera, Paperclip } from 'lucide-react-native'
import { ActionSheetModal } from '../../../../components/sheets/ActionSheetModal'
import { COMPOSER_CONTROL_HIT_SLOP } from '../../../../components/composer-input/composer-input-styles'
import { pressedStyle } from '../../../../theme/mobile-theme'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { mobileNativeChatAttachActions } from '../../composer/attachments/mobile-native-chat-attach-actions'

/** The answer box's paperclip, Photos or Files as the composer's + offers them, and its camera. */
export function MobileNativeChatAskAttachButton({
  onPhotos,
  onFiles,
  onTakePhoto,
  uploading,
  disabled
}: {
  onPhotos: () => void
  onFiles: () => void
  /** Absent where the camera can't be opened. */
  onTakePhoto?: () => void
  uploading: boolean
  disabled: boolean
}): React.JSX.Element {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const [open, setOpen] = useState(false)
  const buttonStyle = ({ pressed }: PressableStateCallbackType) => [
    { padding: 4, opacity: disabled ? 0.4 : 1 },
    pressed && pressedStyle
  ]
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('chat.ask.attach', 'Attach files')}
        hitSlop={COMPOSER_CONTROL_HIT_SLOP}
        disabled={disabled}
        onPress={() => {
          Keyboard.dismiss()
          setOpen(true)
        }}
        style={buttonStyle}
      >
        {uploading ? (
          <ActivityIndicator size="small" color={colors.textSecondary} />
        ) : (
          <Paperclip size={18} color={colors.textSecondary} />
        )}
      </Pressable>
      {onTakePhoto ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('chat.ask.takePhoto', 'Take photo')}
          hitSlop={COMPOSER_CONTROL_HIT_SLOP}
          disabled={disabled}
          onPress={() => {
            Keyboard.dismiss()
            onTakePhoto()
          }}
          style={buttonStyle}
        >
          <Camera size={18} color={colors.textSecondary} />
        </Pressable>
      ) : null}
      <ActionSheetModal
        visible={open}
        actions={mobileNativeChatAttachActions({ onPhotos, onFiles, t })}
        onClose={() => setOpen(false)}
      />
    </>
  )
}
