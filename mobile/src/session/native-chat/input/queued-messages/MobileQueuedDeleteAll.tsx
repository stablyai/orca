import { useState } from 'react'
import { Trash2 } from 'lucide-react-native'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import { ActionSheetModal } from '../../../../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useNativeChatFontScale } from '../../preferences/native-chat-text-settings'
import { chatMetaType } from '../../transcript/messages/mobile-native-chat-message-styles'
import { queuedCountLabel } from './MobileQueuedCardHeader'
import { queuedMessageStylesSheet } from './mobile-native-chat-queued-message-styles'

/** The header's Delete all: its button, and the sheet that asks first. */
export function MobileQueuedDeleteAll({
  ids,
  offered,
  pending,
  disabled,
  onConfirm
}: {
  ids: readonly string[]
  /** False hides the button but keeps this mounted, so a closing sheet can slide away. */
  offered: boolean
  pending: boolean
  disabled: boolean
  onConfirm: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(queuedMessageStylesSheet)
  const type = chatMetaType(useNativeChatFontScale())
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const [asked, setAsked] = useState<{ ids: readonly string[]; open: boolean } | null>(null)
  // A changed list closes the question, so a confirm never deletes a message it did not count.
  const asking = asked?.open === true && offered && asked.ids.join('\u0000') === ids.join('\u0000')
  if (asked?.open && !asking) {
    setAsked({ ...asked, open: false })
  }
  const label = t('chat.queuedMessages.deleteAll', 'Delete all')
  return (
    <>
      {offered ? (
        <MobilePendingButton
          label={label}
          icon={<Trash2 size={type.fontSize} color={colors.textPrimary} strokeWidth={2} />}
          iconOnly
          style={[styles.headerAction, styles.card]}
          spinnerColor={colors.textPrimary}
          pending={pending}
          disabled={disabled}
          onPress={() => setAsked({ ids, open: true })}
        />
      ) : null}
      <ActionSheetModal
        visible={asking}
        title={queuedCountLabel(asked?.ids.length ?? 0, t)}
        actions={[
          {
            label,
            icon: Trash2,
            destructive: true,
            disabled: !asking || disabled,
            onPress: onConfirm
          }
        ]}
        onClose={() => setAsked(asked && { ...asked, open: false })}
      />
    </>
  )
}
