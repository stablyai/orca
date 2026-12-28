import { useEffect, useMemo, useState } from 'react'
import { chatTreeRead } from '@/components/bots/chat-tree/use-bot-chat-tree'
import { botRefKey } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import type { Bot } from '#shared/bot-types'
import { canonicalExecutionHostId } from '#shared/execution-host/execution-host'
import { dashboardWorkerSessions, watchLegacyWorkerSessions } from './dashboard-worker-sessions'

type BotOwners = ReadonlyMap<string, Bot | null>
export type DashboardBotLineage = { dispatches: BotOwners; parents: BotOwners; treesReady: boolean }

function addOwner(
  owners: Map<string, Bot | null>,
  bot: Bot,
  id: string | undefined | null,
  hostId?: string
): void {
  if (!id) {
    return
  }
  const key = botRefKey({ hostId: canonicalExecutionHostId(hostId) ?? bot.hostId, id })
  const owner = owners.get(key)
  owners.set(key, owner === undefined || owner === bot ? bot : null)
}

function readLineage(bots: readonly Bot[]): DashboardBotLineage {
  const dispatches = new Map<string, Bot | null>()
  const parents = new Map<string, Bot | null>()
  let treesReady = true
  for (const bot of bots) {
    if (bot.chatSessionId) {
      addOwner(parents, bot, chatPaneKey(bot.chatSessionId))
    }
    const key = botRefKey(bot)
    const tree = chatTreeRead.snapshot(key)
    if (!tree || !chatTreeRead.landed(key) || chatTreeRead.refreshFailed(key)) {
      treesReady = false
    }
    if (!tree) {
      continue
    }
    for (const id of dashboardWorkerSessions(tree)) {
      addOwner(parents, bot, chatPaneKey(id))
    }
    for (const chat of tree.chats) {
      addOwner(parents, bot, chat.run ? chat.run.paneKey : chatPaneKey(chat.chatId))
      if (chat.liveSessionId) {
        addOwner(parents, bot, chatPaneKey(chat.liveSessionId))
      }
      for (const worker of [...chat.running, ...chat.finished]) {
        addOwner(dispatches, bot, worker.dispatchId, worker.hostId)
      }
    }
  }
  return { dispatches, parents, treesReady }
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
      current.treesReady === next.treesReady &&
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
    const failed = (): boolean =>
      chatTreeRead.state(key) === 'failed' || chatTreeRead.refreshFailed(key)
    const retryIfFailed = (): void => {
      if (!failed()) {
        retried = false
      } else if (!retried) {
        retried = true
        void chatTreeRead.requestSettled(bot, undefined, () => active && failed())
      }
    }
    let stopWorkers: (() => void) | undefined
    const updateTree = (): void => {
      retryIfFailed()
      stopWorkers?.()
      const tree = chatTreeRead.snapshot(key)
      stopWorkers =
        tree && chatTreeRead.landed(key) ? watchLegacyWorkerSessions(bot, tree, refresh) : undefined
    }
    const unsubscribe = chatTreeRead.subscribe(bot, () => {
      updateTree()
      refresh()
    })
    updateTree()
    if (!failed() && !chatTreeRead.landed(key) && !chatTreeRead.reading(key)) {
      chatTreeRead.request(bot)
    }
    const stopNotices = onBotsChanged(() => chatTreeRead.request(bot), bot.hostId, {
      botId: bot.id,
      kinds: chatTreeRead.kinds
    })
    return () => {
      active = false
      unsubscribe()
      stopWorkers?.()
      stopNotices()
    }
  })
  if (watchedBots.length) {
    // Reads by other surfaces can disambiguate a worker without the sidebar fetching every Bot.
    if (watchedBots.length < bots.length) {
      const watchedKeys = new Set(watchedBots.map(botRefKey))
      for (const bot of bots) {
        const key = botRefKey(bot)
        if (!watchedKeys.has(key)) {
          stop.push(chatTreeRead.subscribePending(key, refresh))
        }
      }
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
