import { useState } from 'react'
import { View } from 'react-native'
import { Trash2 } from 'lucide-react-native'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import { ActionSheetModal } from '../../../../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { spacing } from '../../../../theme/mobile-theme'
import { useLargeSystemText } from '../../../../theme/use-large-system-text'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useNativeChatFontScale } from '../../preferences/native-chat-text-settings'
import { chatMetaType } from '../../transcript/messages/mobile-native-chat-message-styles'
import { queuedCountLabel } from './MobileQueuedCardHeader'
import {
  QUEUE_ICON_COLUMN,
  queuedMessageStylesSheet
} from './mobile-native-chat-queued-message-styles'

/** The header's Delete all: its button, and the sheet that asks first. */
export function MobileQueuedDeleteAll({
  ids,
  pending,
  disabled,
  givesSendAllGap,
  onConfirm
}: {
  ids: readonly string[]
  pending: boolean
  disabled: boolean
  /** Paused with Send all shown: the gap after Send all comes out of this button's empty left side. */
  givesSendAllGap: boolean
  onConfirm: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(queuedMessageStylesSheet)
  const type = chatMetaType(useNativeChatFontScale())
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const largeText = useLargeSystemText()
  // On one line the button is narrower; its clear right border keeps the icon and spinner over the row icons.
  const gapStyle = largeText
    ? { marginLeft: -spacing.sm }
    : {
        minWidth: QUEUE_ICON_COLUMN - spacing.sm,
        paddingHorizontal: 0,
        borderRightWidth: spacing.sm,
        borderColor: 'transparent'
      }
  const [asked, setAsked] = useState<{ ids: readonly string[]; open: boolean } | null>(null)
  // A changed list closes the question, so a confirm never deletes a message it did not count.
  const asking = asked?.open === true && asked.ids.join('\u0000') === ids.join('\u0000')
  if (asked?.open && !asking) {
    setAsked({ ...asked, open: false })
  }
  const label = t('chat.queuedMessages.deleteAll', 'Delete all')
  return (
    <>
      {/* Keeps Resume off the icon; gives way first on a full row. */}
      {givesSendAllGap && !largeText ? (
        <View style={{ flexBasis: spacing.sm, flexShrink: 10_000 }} />
      ) : null}
      <MobilePendingButton
        label={label}
        icon={<Trash2 size={type.fontSize} color={colors.textPrimary} strokeWidth={2} />}
        iconOnly
        style={[styles.headerAction, styles.card, givesSendAllGap && gapStyle]}
        spinnerColor={colors.textPrimary}
        pending={pending}
        disabled={disabled}
        onPress={() => setAsked({ ids, open: true })}
      />
      {/* Kept until the closed sheet has slid away. */}
      {asked ? (
        <ActionSheetModal
          visible={asking}
          title={queuedCountLabel(asked.ids.length, t)}
          actions={[
            {
              label,
              icon: Trash2,
              destructive: true,
              disabled: !asking || disabled,
              onPress: onConfirm
            }
          ]}
          onClose={() => setAsked({ ...asked, open: false })}
          onAfterClose={() => setAsked((current) => (current?.open ? current : null))}
        />
      ) : null}
    </>
  )
}
