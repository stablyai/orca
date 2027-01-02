import { useState, type ReactElement } from 'react'
import { ALargeSmall } from 'lucide-react-native'
import type { ActionSheetAction } from '../../../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { MobileNativeChatTextSizeSheet } from './MobileNativeChatTextSizeSheet'

/** A chat menu's Text size row, and the sheet it opens once the menu has gone. */
export function useMobileNativeChatTextSize(): { action: ActionSheetAction; sheet: ReactElement } {
  const t = useMobileTranslation()
  const [open, setOpen] = useState(false)
  return {
    action: {
      id: 'textSize',
      label: t('settings.nativeChatText.size', 'Text size'),
      icon: ALargeSmall,
      closeBeforePress: true,
      onPress: () => setOpen(true)
    },
    sheet: <MobileNativeChatTextSizeSheet visible={open} onClose={() => setOpen(false)} />
  }
}
