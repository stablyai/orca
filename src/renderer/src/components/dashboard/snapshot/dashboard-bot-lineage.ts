import { useEffect, useMemo, useState } from 'react'
import { chatTreeRead } from '@/components/bots/use-bot-chat-tree'
import { botRefKey } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { chatPaneKey } from '../../../../../shared/agent-session/view/chat-pane-address'
import type { Bot } from '../../../../../shared/bot-types'

type BotOwners = ReadonlyMap<string, Bot | null>
export type DashboardBotLineage = { dispatches: BotOwners; parents: BotOwners }

function addOwner(owners: Map<string, Bot | null>, bot: Bot, id: string | undefined | null): void {
  if (!id) {
    return
  }
  const key = botRefKey({ hostId: bot.hostId, id })
  const owner = owners.get(key)
  owners.set(key, owner === undefined || owner === bot ? bot : null)
}

function readLineage(bots: readonly Bot[]): DashboardBotLineage {
  const dispatches = new Map<string, Bot | null>()
  const parents = new Map<string, Bot | null>()
  for (const bot of bots) {
    if (bot.chatSessionId) {
      addOwner(parents, bot, chatPaneKey(bot.chatSessionId))
    }
    for (const chat of chatTreeRead.snapshot(botRefKey(bot))?.chats ?? []) {
      addOwner(parents, bot, chat.run ? chat.run.paneKey : chatPaneKey(chat.chatId))
      if (chat.liveSessionId) {
        addOwner(parents, bot, chatPaneKey(chat.liveSessionId))
      }
      for (const worker of [...chat.running, ...chat.finished]) {
        addOwner(dispatches, bot, worker.dispatchId)
      }
    }
  }
  return { dispatches, parents }
}

function sameOwners(a: BotOwners, b: BotOwners): boolean {
  return a.size === b.size && Array.from(a).every(([key, owner]) => b.get(key) === owner)
}

export function watchDashboardBotLineage(
  bots: readonly Bot[],
  onChange: (lineage: DashboardBotLineage | undefined) => void,
  watchedBots = bots
): () => void {
  let current: DashboardBotLineage | undefined
  const refresh = (): void => {
    const next = readLineage(bots)
    if (
      current &&
      sameOwners(current.dispatches, next.dispatches) &&
      sameOwners(current.parents, next.parents)
    ) {
      return
    }
    current = next
    onChange(next)
  }
  const stop = watchedBots.map((bot) => {
    const key = botRefKey(bot)
    let active = true
    let retried = false
    const retryIfFailed = (): void => {
      if (!retried && chatTreeRead.state(key) === 'failed') {
        retried = true
        void chatTreeRead.requestSettled(
          bot,
          undefined,
          () => active && chatTreeRead.state(key) === 'failed'
        )
      }
    }
    const unsubscribe = chatTreeRead.subscribe(bot, () => {
      retryIfFailed()
      refresh()
    })
    if (chatTreeRead.state(key) === 'failed') {
      retryIfFailed()
    } else if (!chatTreeRead.landed(key) && !chatTreeRead.reading(key)) {
      chatTreeRead.request(bot)
    }
    const stopNotices = onBotsChanged(() => chatTreeRead.request(bot), bot.hostId, {
      botId: bot.id,
      kinds: chatTreeRead.kinds
    })
    return () => {
      active = false
      unsubscribe()
      stopNotices()
    }
  })
  if (watchedBots.length) {
    // Reads by other surfaces can disambiguate a worker without the sidebar fetching every Bot.
    if (watchedBots.length < bots.length) {
      stop.push(chatTreeRead.subscribePending(refresh))
    }
    refresh()
  } else {
    onChange(undefined)
  }
  return () => stop.forEach((unsubscribe) => unsubscribe())
}

export function useDashboardBotLineage(
  bots: readonly Bot[],
  watchedBots = bots
): DashboardBotLineage | undefined {
  const [current, setCurrent] = useState<{
    bots: readonly Bot[]
    lineage: DashboardBotLineage | undefined
  }>()
  useEffect(
    () =>
      watchDashboardBotLineage(
        bots,
        (lineage) => setCurrent(lineage && { bots, lineage }),
        watchedBots
      ),
    [bots, watchedBots]
  )
  return useMemo(() => {
    if (!watchedBots.length) {
      return undefined
    }
    // Kept chat trees preserve dispatch ownership before the new catalog's effect reattaches.
    return current?.bots === bots ? current.lineage : readLineage(bots)
  }, [bots, watchedBots, current])
}
