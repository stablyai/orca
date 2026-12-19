import { MessageSquarePlus } from 'lucide-react'
import { ContextMenuItem, ContextMenuShortcut } from '@/components/ui/context-menu'
import { useOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  requestSideChatInTab,
  tabHasSideChatAgentPane
} from '../../terminal-pane/side-chat/side-chat-tab-open'

/** The tab menu's route to a side chat; the mounted pane picks which agent pane it forks. */
export function SideChatTabMenuItem({
  tabId,
  isActive,
  onActivate
}: {
  tabId: string
  isActive: boolean
  onActivate: (tabId: string) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const hasSideChatAgentPane = useAppStoreKey('agentStatusByPaneKey', (statuses) =>
    tabHasSideChatAgentPane(statuses, tabId)
  )
  const shortcut = useOptionalShortcutLabel('terminal.toggleSideChat')
  if (!hasSideChatAgentPane) {
    return null
  }
  const openSideChat = (): void => {
    if (!isActive) {
      onActivate(tabId)
    }
    requestSideChatInTab(tabId)
  }
  return (
    <ContextMenuItem onSelect={openSideChat}>
      <MessageSquarePlus className="size-3.5 shrink-0" />
      {t('components.sideChat.open', 'Open Side Chat')}
      {shortcut ? <ContextMenuShortcut>{shortcut}</ContextMenuShortcut> : null}
    </ContextMenuItem>
  )
}
