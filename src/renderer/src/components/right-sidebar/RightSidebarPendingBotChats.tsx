import { Suspense } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import type { Bot } from '../../../../shared/bot-types'

const BotChatsTab = lazyWithRetry(
  () => import('../bots/chats/BotChatsPanel').then((module) => ({ default: module.BotChatsTab })),
  { reloadKey: 'right-sidebar-pending-bot-chats' }
)

/** A shared agent clicked before its host listed it: its chats load once it opens. */
export function RightSidebarPendingBotChats({ bot }: { bot: Bot }): React.JSX.Element {
  return (
    <Suspense fallback={null}>
      <BotChatsTab key={bot.id} bot={bot} />
    </Suspense>
  )
}
