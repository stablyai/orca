import { useState } from 'react'
import { Keyboard } from 'react-native'
import { Paperclip } from 'lucide-react-native'
import { ActionSheetModal } from '../../../../components/sheets/ActionSheetModal'
import { IconButton } from '../../../../ui/components/IconButton'
import { ActivityIndicator, View } from '../../../../ui/primitives'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { mobileNativeChatAttachActions } from '../../composer/attachments/mobile-native-chat-attach-actions'

/** The answer box's paperclip: Photos or Files, as the composer's + offers them. */
export function MobileNativeChatAskAttachButton({
  onPhotos,
  onFiles,
  uploading,
  disabled
}: {
  onPhotos: () => void
  onFiles: () => void
  uploading: boolean
  disabled: boolean
}): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const [open, setOpen] = useState(false)
  return (
    <>
      {uploading ? (
        <View
          accessibilityRole="button"
          accessibilityLabel={t('chat.ask.attach', 'Attach files')}
          accessibilityState={{ disabled: true, busy: true }}
          className="size-11 items-center justify-center"
        >
          <ActivityIndicator size="small" color={colors.mutedForeground} />
        </View>
      ) : (
        <IconButton
          icon={Paperclip}
          accessibilityLabel={t('chat.ask.attach', 'Attach files')}
          disabled={disabled}
          onPress={() => {
            Keyboard.dismiss()
            setOpen(true)
          }}
        />
      )}
      <ActionSheetModal
        visible={open}
        actions={mobileNativeChatAttachActions({ onPhotos, onFiles, t })}
        onClose={() => setOpen(false)}
      />
    </>
  )
}
