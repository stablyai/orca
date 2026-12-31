import React, { createContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import {
  CheckCircle2,
  CircleAlert,
  CircleHelp,
  LoaderCircle,
  Plus,
  Dot,
  Network
} from 'lucide-react'
import type { Bot } from '#shared/bot-types'
import type { BotChatTreeWorker } from '#shared/bots/chat-tree/bot-chat-tree'
import { isBotItemSnoozed } from '#shared/bots/items/bot-items'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { callBotRpc } from '@/lib/bot-hosts'
import { openBotHomeTab } from '@/lib/bot-catalog'
import { useNow } from '@/lib/window-activity/use-now'
import { ContextMenuItem } from '@/components/ui/context-menu'
import { useBotOwnChatTree, type BotChatTree } from '../../chat-tree/use-bot-chat-tree'
import { useBotItems } from '../../items/list/use-bot-items'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { openWorkspaceChatRow } from '../../chats/bot-session-open'
import { botNewChatLaunch } from '../../chats/use-bot-new-chat-launch'
import {
  buildThreads,
  groupSessions,
  withPendingHome,
  ownState,
  destinations,
  type State,
  type Thread,
  type Link
} from './chat-navigation'

const preference = 'orca.bots.taskNavigation'
function observe(callback: () => void) {
  window.addEventListener(preference, callback)
  window.addEventListener('storage', callback)
  return () => {
    window.removeEventListener(preference, callback)
    window.removeEventListener('storage', callback)
  }
}
function enabled() {
  try {
    return localStorage.getItem(preference) === '1'
  } catch {
    return false
  }
}
export function useTaskNavigation() {
  return useSyncExternalStore(observe, enabled)
}
export function TaskNavigationMenu() {
  const t = useTranslate()
  const active = useTaskNavigation()
  return (
    <ContextMenuItem
      onSelect={() => {
        localStorage.setItem(preference, active ? '0' : '1')
        window.dispatchEvent(new Event(preference))
      }}
    >
      <Network className="size-3.5" />
      {active
        ? t('bots.navigation.off', 'Turn off task navigation')
        : t('bots.navigation.on', 'Turn on task navigation')}
    </ContextMenuItem>
  )
}

export function StatusIcon({ state }: { state: State }) {
  switch (state) {
    case 'running':
      return <LoaderCircle aria-hidden className="size-3 animate-spin text-blue-500" />
    case 'failed':
      return <CircleAlert aria-hidden className="size-3 text-destructive" />
    case 'completed':
      return <CheckCircle2 aria-hidden className="size-3 text-green-600" />
    case 'needsYou':
      return <CircleHelp aria-hidden className="size-3 text-amber-600" />
    case 'unread':
      return <Dot aria-hidden className="size-3 text-blue-500" />
  }
}

type Card = { nodes: Thread[]; links: Link[] }
const cards = new Map<string, Card>()
const listeners = new Set<() => void>()
let snapshot = new Map<string, Thread>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
function refresh() {
  const all = [...cards.values()]
  snapshot = buildThreads(
    all.flatMap((c) => c.nodes),
    all.flatMap((c) => c.links)
  )
  for (const listener of listeners) {
    listener()
  }
}
function current() {
  return snapshot
}
type Navigation = {
  tree: BotChatTree
  nodes: Map<string, Thread>
  summary: React.ReactNode
  open: () => void
  home: () => void
  create: React.ReactNode
  jump?: { id: string }
}
export const TaskContext = createContext<Navigation | null>(null)

function useResults(bot: Bot, tree: BotChatTree) {
  const [results, setResults] = useState(new Map<string, State>())
  const pending = JSON.stringify(
    tree.chats
      .filter((c) => !c.closed && c.unread && c.live === 'idle')
      .map((c) => [c.chatId, c.liveSessionId ?? c.chatId, c.turnDone?.at ?? c.lastActiveAt])
  )
  const { hostId } = bot
  useEffect(() => {
    let stale = false
    async function read() {
      const next = new Map<string, State>()
      for (const [id, sessionId, at] of JSON.parse(pending) as [string, string, number][]) {
        if (stale) {
          return
        }
        try {
          const reply = await callBotRpc({ hostId }, 'agentSession.history', {
            sessionId,
            direction: 'tail',
            limit: 1
          })
          const turn = reply.ok ? reply.page.latestTurn?.turn : null
          if (turn?.state === 'completed' && turn.outcome === 'success') {
            next.set(`${id}/${at}`, 'completed')
          }
          if (turn?.outcome === 'failure') {
            next.set(`${id}/${at}`, 'failed')
          }
        } catch (error) {
          console.warn('[bots] Could not verify unread turn', error)
        }
      }
      if (!stale) {
        setResults(next)
      }
    }
    void read()
    return () => {
      stale = true
    }
  }, [hostId, pending])
  return results
}

function useCard(bot: Bot, tree: BotChatTree) {
  const itemRead = useBotItems(bot)
  const items = itemRead.read?.items
  const now = useNow(30000, !!items?.some((i) => i.status === 'needs_you' && i.snoozedUntil))
  const ack = useAppStoreKey('acknowledgedAgentsByPaneKey')
  const marked = useAppStoreKey('unreadAgentCompletionPanes')
  const results = useResults(bot, tree)
  const links = useMemo(
    () =>
      tree.chats.flatMap((c) =>
        (c.delegations ?? []).map((edge) => ({ from: c.chatId, to: edge.target, at: edge.at }))
      ),
    [tree.chats]
  )
  const { chats } = tree
  const nodes = useMemo(() => {
    const unread = (w: BotChatTreeWorker) => {
      const pane = w.paneKey ?? (w.chatSessionId ? chatPaneKey(w.chatSessionId) : undefined)
      if (!pane) {
        return false
      }
      const read = ack[pane]
      return (
        !!marked[pane] || (!w.settledUndated && !!w.settledAt && read != null && read < w.settledAt)
      )
    }
    return chats
      .filter((c) => !c.closed)
      .map((chat) => {
        const matches = items?.filter((i) => i.chat?.id === chat.chatId && !i.chat.gone) ?? []
        const ask = matches.find((i) => i.status === 'needs_you' && !isBotItemSnoozed(i, now))
        const title = ask?.title ?? (matches.length === 1 ? matches[0].title : null)
        const workers = groupSessions(chat, unread)
        const result = results.get(`${chat.chatId}/${chat.turnDone?.at ?? chat.lastActiveAt}`)
        const status = ownState(chat, !!ask, workers, result, unread)
        return {
          bot,
          chat: title && /^https?:\/\/\S+$/i.test(chat.title) ? { ...chat, title } : chat,
          status,
          workers,
          children: []
        }
      })
  }, [chats, bot, items, results, now, ack, marked])
  useEffect(() => {
    cards.set(bot.id, { nodes, links })
    refresh()
    return () => {
      cards.delete(bot.id)
      refresh()
    }
  }, [bot.id, nodes, links])
  const ready =
    itemRead.state === 'ready' &&
    !itemRead.refreshFailed &&
    tree.state === 'ready' &&
    !tree.refreshFailed
  return {
    ready,
    retryItems: itemRead.retry,
    pendingHome: nodes.find((n) => !n.chat.chatId && n.chat.origin === 'home')
  }
}

export function TaskNavigation({
  bot,
  expand,
  children
}: {
  bot: Bot
  expand: () => void
  children: React.ReactNode
}) {
  const t = useTranslate()
  const tree = useBotOwnChatTree(bot)
  const { ready, retryItems, pendingHome } = useCard(bot, tree)
  const all = useSyncExternalStore(subscribe, current)
  const nodes = useMemo(() => withPendingHome(all, pendingHome), [all, pendingHome])
  const [jump, setJump] = useState<{ id: string }>()
  const value = useMemo(() => {
    const groups = destinations(nodes, bot.id)
    function home() {
      void openBotHomeTab(bot)
    }
    function go(n?: Thread) {
      if (!n) {
        if (ready) {
          home()
        } else {
          tree.retry()
          retryItems()
        }
        return
      }
      expand()
      setJump({ id: n.chat.chatId })
      if (n.chat.origin === 'home') {
        home()
      } else {
        openWorkspaceChatRow(bot, n.chat)
      }
    }
    const labels = {
      needsYou: t('bots.navigation.needsYou', 'Needs you'),
      running: t('bots.navigation.running', 'Running'),
      completed: t('bots.navigation.completed', 'Completed'),
      failed: t('bots.navigation.failed', 'Failed'),
      unread: t('bots.navigation.unread', 'Unread')
    }
    const summary = (
      <div className="flex min-w-0 items-center gap-1 overflow-x-auto text-xs text-muted-foreground [scrollbar-width:none] @container">
        {groups.length === 0
          ? ready
            ? t('bots.navigation.idle', 'Idle')
            : '…'
          : groups.map(({ state, count, target }) => (
              <button
                type="button"
                className="flex shrink-0 items-center gap-0.5 rounded-sm hover:text-foreground"
                key={state}
                aria-label={`${count} ${labels[state]}`}
                title={`${count} ${labels[state]} · ${target.chat.title}`}
                onClick={(e) => {
                  e.stopPropagation()
                  go(target)
                }}
              >
                <StatusIcon state={state} />
                {count}{' '}
                <span className={groups.length > 1 ? 'hidden @[140px]:inline' : undefined}>
                  {labels[state]}
                </span>
              </button>
            ))}
      </div>
    )
    const create = (
      <button
        type="button"
        aria-label={t('bots.navigation.new', 'New chat')}
        className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent"
        onClick={(e) => {
          e.stopPropagation()
          botNewChatLaunch(bot).startSideChat(bot.agent)
        }}
      >
        <Plus className="size-3.5" />
      </button>
    )
    return { nodes, tree, summary, create, open: () => go(groups[0]?.target), home, jump }
  }, [bot, tree, nodes, jump, expand, t, ready, retryItems])
  return <TaskContext.Provider value={value}>{children}</TaskContext.Provider>
}
