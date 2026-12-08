import { lazy, Suspense } from 'react'
import type { Bot } from '../../../../shared/bot-types'

const BotChatsTab = lazy(() =>
  import('../bots/BotChatsPanel').then((module) => ({ default: module.BotChatsTab }))
)

/** A shared agent clicked before its host listed it: its chats load once it opens. */
export function RightSidebarPendingBotChats({ bot }: { bot: Bot }): React.JSX.Element {
  return (
    <Suspense fallback={null}>
      <BotChatsTab key={bot.id} bot={bot} />
    </Suspense>
  )
}
