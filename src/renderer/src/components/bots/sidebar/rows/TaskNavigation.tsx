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
import { useConfirmedBotOthersWorkScope } from '@/lib/bot-own-work'
import { normalizeExecutionHostId } from '#shared/execution-host/execution-host'
import type { Bot } from '#shared/bot-types'
import { botOwnChatTree, type BotChatTreeWorker } from '#shared/bots/chat-tree/bot-chat-tree'
import { useTaskPages } from './use-task-pages'
import { isBotItemSnoozed } from '#shared/bots/items/bot-items'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import { useTranslate } from '@/i18n/use-translate'
import { callBotRpc } from '@/lib/bot-hosts'
import { openBotHomeTab } from '@/lib/bot-catalog'
import { useNow } from '@/lib/window-activity/use-now'
import { ContextMenuItem } from '@/components/ui/context-menu'
import { useBotChatTree, type BotChatTree } from '../../chat-tree/use-bot-chat-tree'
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
        try {
          localStorage.setItem(preference, active ? '0' : '1')
        } catch (error) {
          console.warn('[bots] Could not save task navigation preference', error)
          return
        }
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
      return (
        <LoaderCircle aria-hidden className="size-3 animate-spin text-workspace-status-progress" />
      )
    case 'failed':
      return <CircleAlert aria-hidden className="size-3 text-destructive" />
    case 'completed':
      return <CheckCircle2 aria-hidden className="size-3 text-status-success" />
    case 'needsYou':
      return <CircleHelp aria-hidden className="size-3 text-status-warning" />
    case 'unread':
      return <Dot aria-hidden className="size-3 text-workspace-status-progress" />
  }
}

type Card = {
  nodes: Thread[]
  links: Link[]
  tree: BotChatTree
  ready: boolean
  failed: boolean
  retryItems: () => void
}
const cards = new Map<string, Card>()
const listeners = new Set<() => void>()
let snapshot = { nodes: new Map<string, Thread>(), cards: new Map(cards) }
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
function refresh() {
  const all = [...cards.values()]
  const links = all.flatMap((c) => c.links)
  const known = new Set(all.flatMap((c) => c.tree.chats.map((chat) => chat.chatId)))
  // A link only names the other chat. Until the roster reads land, a missing
  // target may still belong to an unreadable bot rather than a closed chat.
  const unresolved = new Set(links.filter((edge) => !known.has(edge.to)).map((edge) => edge.from))
  const missing =
    all.find((c) => c.tree.state === 'failed' || c.tree.refreshFailed) ??
    all.find((c) => c.tree.state !== 'ready')
  const entries = all.flatMap((card) =>
    card.nodes.map((node) => {
      const source = !card.ready ? card : unresolved.has(node.chat.chatId) ? missing : undefined
      if (!source) {
        return node
      }
      const retry = source.failed
        ? () => {
            source.tree.retry()
            source.retryItems()
          }
        : undefined
      return { ...node, readIssue: { retry } }
    })
  )
  snapshot = { cards: new Map(cards), nodes: buildThreads(entries, links) }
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
  jump?: { id: string; finish: () => void }
}
export const TaskContext = createContext<Navigation | null>(null)

function useResults(bot: Bot, tree: BotChatTree, excluded: Set<string>) {
  const [results, setResults] = useState(new Map<string, State>())
  const pending = JSON.stringify(
    tree.chats
      .filter((c) => !c.closed && !excluded.has(c.chatId) && c.unread && c.live === 'idle')
      .map((c) => [c.chatId, c.liveSessionId ?? c.chatId, c.turnDone?.at ?? c.lastActiveAt])
  )
  const { hostId } = bot
  useEffect(() => {
    let stale = false
    async function read() {
      const next = new Map<string, State>()
      const requests: [string, string, number][] = JSON.parse(pending)
      for (const [id, sessionId, at] of requests) {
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

// Keep both ends of a handoff subscribed independently of the virtual row lifetime.
export function TaskSources({ bots }: { bots: readonly Bot[] }) {
  const active = useTaskNavigation()
  return active
    ? bots
        .filter((b) => b.hostId === 'local' && !b.shareViewer)
        .map((bot) => <TaskSource key={bot.id} bot={bot} />)
    : null
}

function TaskSource({ bot }: { bot: Bot }) {
  const raw = useBotChatTree(bot)
  const pageFor = useTaskPages(raw)
  const tree = botOwnChatTree(raw)
  const others = useConfirmedBotOthersWorkScope(bot)
  const excluded = useMemo(
    () =>
      new Set(
        tree.chats
          .filter((c) => c.person || c.homeOf !== undefined || others?.hasChat(c.chatId))
          .map((c) => c.chatId)
      ),
    [tree.chats, others]
  )
  const itemRead = useBotItems(bot)
  const items = itemRead.read?.items
  const now = useNow(30000, !!items?.some((i) => i.status === 'needs_you' && i.snoozedUntil))
  const candidates = useMemo(
    () =>
      tree.chats.flatMap((c) =>
        c.closed
          ? []
          : [...c.running, ...c.finished].flatMap((worker) => {
              const pane =
                worker.paneKey ??
                (worker.chatSessionId ? chatPaneKey(worker.chatSessionId) : undefined)
              return pane ? [{ worker, pane }] : []
            })
      ),
    [tree.chats]
  )
  const unreadWorkers = useAppStoreFields(
    ['acknowledgedAgentsByPaneKey', 'unreadAgentCompletionPanes'],
    useShallow((s) =>
      candidates.filter(({ worker, pane }) => {
        const read = s.acknowledgedAgentsByPaneKey[pane]
        return (
          !!s.unreadAgentCompletionPanes[pane] ||
          (!worker.settledUndated && !!worker.settledAt && read != null && read < worker.settledAt)
        )
      })
    )
  )
  const results = useResults(bot, tree, excluded)
  const links = useMemo(
    () =>
      tree.chats.flatMap((c) =>
        (c.delegations ?? []).map((edge) => ({ from: c.chatId, to: edge.target, at: edge.at }))
      ),
    [tree.chats]
  )
  const { chats } = tree
  const nodes = useMemo(() => {
    const pending = new Set(unreadWorkers.map((c) => c.worker))
    const unread = (worker: BotChatTreeWorker) => pending.has(worker)
    return chats
      .filter((c) => !c.closed)
      .map((chat) => {
        const matches = items?.filter((i) => i.chat?.id === chat.chatId && !i.chat.gone) ?? []
        const ask = matches.find((i) => i.status === 'needs_you' && !isBotItemSnoozed(i, now))
        const title = ask?.title ?? (matches.length === 1 ? matches[0].title : null)
        const skip = excluded.has(chat.chatId)
        const workers = groupSessions(chat, unread, (w) => {
          // A run can be started by the owner inside a teammate's chat, or vice versa.
          if (w.whose !== undefined) {
            return w.whose === 'owner'
          }
          const pane = w.paneKey ?? (w.chatSessionId && chatPaneKey(w.chatSessionId))
          const workspace = w.worktreeId ?? w.placedWorktreeId
          const theirs =
            (pane && others?.hasPane(pane)) ||
            (w.dispatchId && others?.hasDispatch(w.dispatchId)) ||
            (w.run && others?.hasAutomation(w.run.automationId)) ||
            (workspace &&
              others?.hasWorkspace(
                workspace,
                normalizeExecutionHostId(w.hostId) ?? undefined,
                bot.hostId
              ))
          return !skip && !theirs
        })
        const result = results.get(`${chat.chatId}/${chat.turnDone?.at ?? chat.lastActiveAt}`)
        const status = ownState(chat, !!ask, workers, result, unread, skip)
        const page = pageFor(chat.chatId)
        return {
          bot,
          chat: title && /^https?:\/\/\S+$/i.test(chat.title) ? { ...chat, title } : chat,
          excluded: skip,
          status,
          page,
          incomplete: !!page || !!tree.workerDetailsUnavailable,
          retryPage: tree.workerDetailsUnavailable
            ? tree.retry
            : page?.failed && !page.loading
              ? page.next
              : undefined,
          workers,
          children: []
        }
      })
  }, [
    chats,
    bot,
    items,
    results,
    now,
    unreadWorkers,
    excluded,
    others,
    pageFor,
    tree.workerDetailsUnavailable,
    tree.retry
  ])
  const failed =
    itemRead.state === 'failed' ||
    itemRead.refreshFailed ||
    tree.state === 'failed' ||
    tree.refreshFailed ||
    !!tree.workerDetailsUnavailable ||
    !!tree.delegationsUnavailable
  const ready = !failed && itemRead.state === 'ready' && tree.state === 'ready'
  useEffect(() => {
    cards.set(bot.id, { nodes, links, tree, failed, ready, retryItems: itemRead.retry })
    refresh()
  }, [bot.id, nodes, links, tree, failed, ready, itemRead.retry])
  useEffect(
    () => () => {
      cards.delete(bot.id)
      refresh()
    },
    [bot.id]
  )
  return null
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
  const { nodes: all, cards: sources } = useSyncExternalStore(subscribe, current)
  const source = sources.get(bot.id)
  const nodes = useMemo(
    () =>
      withPendingHome(
        all,
        source?.nodes.find((n) => !n.chat.chatId && n.chat.origin === 'home')
      ),
    [all, source]
  )
  const [jump, setJump] = useState<Navigation['jump']>()
  const value = useMemo(() => {
    if (!source) {
      return null
    }
    const { tree, retryItems, ready: readReady } = source
    const pending = [...nodes.values()].filter((n) => n.bot.id === bot.id && n.incomplete)
    const retryPage = pending.find((n) => n.retryPage)?.retryPage
    const readIssue =
      pending.find((n) => n.readIssue?.retry)?.readIssue ??
      pending.find((n) => n.readIssue)?.readIssue
    const more = pending.find((n) => n.more && !n.more.loading && !n.more.failed)?.more
    const failed = source.failed || !!retryPage || !!readIssue?.retry
    const ready = source.ready && pending.length === 0
    const groups = destinations(nodes, bot.id)
    function home() {
      void openBotHomeTab(bot)
    }
    function go(n?: Thread) {
      if (!n) {
        // A missing history page affects the summary, not access to Home.
        if (readReady && !readIssue) {
          home()
        } else if (readIssue?.retry) {
          readIssue.retry()
        } else {
          tree.retry()
          retryItems()
        }
        return
      }
      expand()
      setJump({ id: n.chat.chatId, finish: () => setJump(undefined) })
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
        {pending.length > 0 && (!more || readIssue) && !failed && groups.length > 0 && (
          <LoaderCircle
            aria-label={t('common.loading', 'Loading…')}
            className="size-3 shrink-0 animate-spin"
          />
        )}
        {failed && (
          <button
            type="button"
            className="flex shrink-0 items-center gap-1 text-status-warning"
            title={t('bots.items.view.activityFailed', "Couldn't read.")}
            onClick={(e) => {
              e.stopPropagation()
              if (readIssue?.retry) {
                readIssue.retry()
              } else if (!readReady) {
                tree.retry()
                retryItems()
              } else {
                retryPage?.()
              }
            }}
          >
            <CircleAlert className="size-3" />
            {t('bots.items.retry', 'Retry')}
          </button>
        )}
        {groups.length === 0 && (failed || (more && !readIssue))
          ? null
          : groups.length === 0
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
        {more && !failed && !readIssue && (
          <button
            type="button"
            className="shrink-0 hover:underline"
            onClick={(e) => {
              e.stopPropagation()
              more.next()
            }}
          >
            {t('bots.chats.showMoreCount', 'Show {{count}} more', { count: more.count })}
          </button>
        )}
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
  }, [bot, source, nodes, jump, expand, t])
  return <TaskContext.Provider value={value}>{children}</TaskContext.Provider>
}
