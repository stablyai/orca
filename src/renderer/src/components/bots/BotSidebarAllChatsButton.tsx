import type React from 'react'
import { MessagesSquare } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../shared/bot-types'
import { openBotChatsPanelFromSidebar } from './BotRow'

const CHATS_PANEL_FIELDS = ['rightSidebarOpen', 'rightSidebarEffectiveTab'] as const

/** Entry under the selected bot in the left sidebar that opens its Chats panel (including tabless background chats). */
export function BotSidebarAllChatsButton({
  bot,
  unlistedCount,
  onOpen
}: {
  bot: Bot
  unlistedCount: number
  onOpen: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const chatsOpen = useAppStoreFields(
    CHATS_PANEL_FIELDS,
    (s) => s.rightSidebarOpen && s.rightSidebarEffectiveTab === 'bot-chats'
  )
  const label =
    unlistedCount > 0
      ? t('bots.chats.allChatsWithMore', 'All chats · {{count}} more', { count: unlistedCount })
      : t('bots.chats.allChats', 'All chats')
  return (
    <Button
      size="xs-tight"
      variant={chatsOpen ? 'ghost-inset' : 'ghost-muted-inset'}
      type="button"
      data-bot-sidebar-all-chats=""
      aria-pressed={chatsOpen}
      className="h-auto min-h-6 justify-start text-left whitespace-normal"
      onClick={() => openBotChatsPanelFromSidebar(bot, onOpen)}
    >
      <MessagesSquare className="size-3 shrink-0" aria-hidden />
      <span className="min-w-0 truncate">{label}</span>
    </Button>
  )
}
