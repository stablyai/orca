import { MobileBotFaceIcon } from '../../components/icons/MobileBotFaceIcon'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'

/** "Send to bot…" as a menu's row. */
export function useSendToBotAction(onSend: () => void): ActionSheetAction {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  return {
    label: t('bots.sendTask.menu', 'Send to bot…'),
    renderIcon: () => <MobileBotFaceIcon size={17} color={colors.textPrimary} />,
    closeBeforePress: true,
    onPress: onSend
  }
}
