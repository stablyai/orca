import { useCallback, useSyncExternalStore } from 'react'
import { readLiveBotHostIds, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { useShallow } from '@/store/shallow'
import { chatTreeRead } from './chat-tree/use-bot-chat-tree'

type ListedBot = BotRef & { hasChatWorkspaceLinks?: boolean }

/** A sleeping filter can keep the row unmounted, so the section holds its own interest in linked bots. */
export function useBotSectionWorkspaceLinks(homes: readonly { bot: ListedBot | null }[]) {
  const live = useSyncExternalStore(subscribeToBotChanges, readLiveBotHostIds, readLiveBotHostIds)
  const selectLinked = useShallow((entries: typeof homes) =>
    entries.flatMap(({ bot }) =>
      bot?.hasChatWorkspaceLinks === true && live.includes(bot.hostId) ? [bot] : []
    )
  )
  const bots = selectLinked(homes)
  const subscribe = useCallback(
    (listener: () => void) => {
      const stops = bots.flatMap((bot) => {
        const release = chatTreeRead.subscribe(bot, listener)
        const refresh = () => chatTreeRead.request(bot)
        refresh()
        return [
          release,
          onBotsChanged(refresh, bot.hostId, {
            botId: bot.id,
            kinds: ['workspaceLinks', 'chats']
          })
        ]
      })
      return () => stops.forEach((stop) => stop())
    },
    [bots]
  )
  const selectLinks = useShallow(
    (refs: readonly BotRef[]) =>
      new Map(
        refs.flatMap((bot) => {
          const key = botRefKey(bot)
          const links = chatTreeRead.snapshot(key)?.workspaceLinks
          return links?.length ? [[key, links] as const] : []
        })
      )
  )
  const snapshot = () => selectLinks(bots)
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}
