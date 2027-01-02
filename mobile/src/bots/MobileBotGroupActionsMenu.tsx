import type { ComponentProps } from 'react'
import { ActionSheetModal } from '../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileNativeChatTextSize } from '../session/native-chat/preferences/use-mobile-native-chat-text-size'
import { botGroupMenuActions } from './bot-group-menu-actions'

/** The room's ⋯: the group's actions, and the chat text size. */
export function MobileBotGroupActionsMenu({
  visible,
  title,
  onClose,
  ...actions
}: Pick<ComponentProps<typeof ActionSheetModal>, 'visible' | 'title' | 'onClose'> &
  Omit<Parameters<typeof botGroupMenuActions>[0], 't' | 'textSize'>) {
  const t = useMobileTranslation()
  const textSize = useMobileNativeChatTextSize()
  return (
    <>
      <ActionSheetModal
        visible={visible}
        title={title}
        actions={botGroupMenuActions({ t, textSize: textSize.action, ...actions })}
        onClose={onClose}
      />
      {textSize.sheet}
    </>
  )
}
