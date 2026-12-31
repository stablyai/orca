import React, { useContext, useEffect, useRef } from 'react'
import { SquareTerminal, ArrowUpRight, ChevronDown } from 'lucide-react'
import type { Bot } from '#shared/bot-types'
import { botChatFoldKey, type BotChatFold } from '#shared/bots/chat-tree/bot-chat-tree'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { useBotChatPress } from '../../chat-tree/BotChatRowControls'
import type { BotSidebarChatView } from '#shared/bots/sidebar/bot-sidebar-tree'
import type { Worktree } from '#shared/worktree/types'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import { botChatTreeWorkerOpen } from '../../chat-tree/BotChatTreeWorkerRow'
import { openTaskWorkerPane } from '../../chats/bot-session-open'
import { StatusIcon, TaskContext } from './TaskNavigation'
import { isFront, type Session, type Thread } from './chat-navigation'

type View = BotSidebarChatView<Worktree>
function Workers({ node, front }: { node: Thread; front?: string }) {
  const t = useTranslate()
  const nav = useContext(TaskContext)
  const page = node.page
  return (
    <>
      {node.workers.map(({ worker, status, titles }: Session) => {
        const open = botChatTreeWorkerOpen(node.bot, worker, openTaskWorkerPane)
        const active = !!front && worker.chatSessionId === front
        const title = worker.title || worker.agent || t('bots.navigation.worker', 'Worker')
        const [prefix, ...rest] = title.split(/[｜|：]/u)
        const short =
          rest.length && node.chat.title.includes(prefix.trim()) ? rest.join(' · ').trim() : title
        return (
          <button
            key={worker.key}
            type="button"
            onClick={open ? () => nav?.openWorker(open) : undefined}
            disabled={!open}
            aria-current={active || undefined}
            title={titles.join('\n')}
            className={cn(
              'flex h-6 w-full items-center gap-1.5 rounded-md px-1 text-xs text-muted-foreground hover:bg-accent',
              active && 'bg-accent'
            )}
          >
            {status ? (
              <StatusIcon state={status} />
            ) : (
              <SquareTerminal className="size-3 shrink-0" />
            )}
            <span className="truncate">{short || title}</span>
            {titles.length > 1 && <span className="shrink-0">×{titles.length}</span>}
          </button>
        )
      })}
      {page && (
        <button
          type="button"
          className="min-h-6 text-xs text-muted-foreground hover:underline"
          disabled={page.loading}
          onClick={page.next}
        >
          {page.failed
            ? t('bots.items.retry', 'Retry')
            : page.loading
              ? t('common.loading', 'Loading…')
              : t('bots.chats.showMoreCount', 'Show {{count}} more', {
                  count: page.count
                })}
        </button>
      )}
    </>
  )
}

function Related({ node }: { node: Thread }) {
  const { chat, bot, status } = node
  const key = botChatFoldKey(bot.hostId, bot.id, chat.chatId)
  const open = useAppStoreEntry('botChatFolds', key) !== 'folded'
  const { toggle } = useBotChatPress(bot, chat.chatId)
  const nav = useContext(TaskContext)
  return (
    <div className="min-w-0">
      <div className="flex items-center pr-6">
        <button
          type="button"
          onClick={() => nav?.openChat(bot, chat)}
          title={chat.title}
          className="flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1 text-xs text-muted-foreground hover:bg-accent"
        >
          {status ? <StatusIcon state={status} /> : <ArrowUpRight className="size-3 shrink-0" />}
          <span className="truncate">
            {bot.name}
            {chat.origin !== 'home' && ` · ${chat.title}`}
          </span>
        </button>
        {!!(node.page || node.workers.length || node.children.length) && (
          <button
            type="button"
            aria-label={bot.name}
            aria-expanded={open}
            className="flex size-6 items-center justify-center"
            onClick={() => toggle(open)}
          >
            <ChevronDown className={cn('size-3', !open && '-rotate-90')} />
          </button>
        )}
      </div>
      {open && (
        <div className="ml-2 border-l pl-2">
          <Workers node={node} />
          {node.children.map((child) => (
            <Related node={child} key={child.chat.chatId} />
          ))}
        </div>
      )}
    </div>
  )
}

function Branch({
  node,
  open,
  front,
  children
}: {
  node: Thread
  open: boolean
  front?: string
  children: React.ReactNode
}) {
  return (
    <div className="relative min-w-0 pl-2 before:absolute before:top-3 before:left-0 before:w-2 before:border-t">
      {children}
      {open && (
        <div className="ml-2 flex flex-col gap-1 border-l pl-2 empty:hidden">
          <Workers node={node} front={front} />
          {node.children
            .filter((c) => c.bot.id !== node.bot.id)
            .map((c) => (
              <Related node={c} key={c.chat.chatId} />
            ))}
        </div>
      )}
    </div>
  )
}

function forest(views: View[], nodes?: Map<string, Thread>) {
  const byId = new Map(views.map((v) => [v.chat.chatId, v]))
  const roots = views.filter((v) => {
    const parent = nodes?.get(v.chat.chatId)?.parent
    return parent === undefined || !byId.has(parent)
  })
  function children(id: string) {
    return nodes?.get(id)?.children.flatMap((c) => byId.get(c.chat.chatId) ?? []) ?? []
  }
  return { roots, children }
}

export function visibleChats(
  views: View[],
  nodes: Map<string, Thread>,
  folds: readonly (BotChatFold | undefined)[]
) {
  const { roots, children } = forest(views, nodes)
  const folded = new Set(views.filter((_, i) => folds[i] === 'folded').map((v) => v.chat.chatId))
  const visible: View[] = []
  function visit(view: View) {
    visible.push(view)
    if (!folded.has(view.chat.chatId)) {
      children(view.chat.chatId).forEach(visit)
    }
  }
  roots.forEach(visit)
  return visible
}

export function ThreadRows({
  bot,
  views,
  folds,
  front,
  render
}: {
  bot: Bot
  views: View[]
  folds: readonly (BotChatFold | undefined)[]
  front?: string
  render: (view: View) => React.ReactNode
}) {
  const nav = useContext(TaskContext)
  const holder = useRef<HTMLDivElement>(null)
  const jump = nav?.jump
  // 首次打开主聊天时，当前 Bot 的列表可能已用正式 ID 替换占位行。
  const jumpId =
    jump?.id === ''
      ? views.find(({ chat }) => chat.origin === 'home' && !chat.closed)?.chat.chatId
      : jump?.id
  const nodes = nav?.nodes
  const last = useRef<typeof jump>(undefined)
  useEffect(() => {
    if (!jump || !nodes || last.current === jump) {
      return
    }
    const target = jumpId === undefined ? undefined : nodes.get(jumpId)
    // 仅当前请求确认成功后才会产生 jump，目标标签可能在其他窗口。
    if (!target) {
      jump.finish()
      return
    }
    let revealing = false
    let p = target.parent
    while (p && nodes.get(p)?.bot.id === bot.id) {
      if (folds[views.findIndex((v) => v.chat.chatId === p)] === 'folded') {
        revealing = true
        appStoreActions.setBotChatFold(bot.hostId, bot.id, p, 'open')
      }
      p = nodes.get(p)?.parent
    }
    const row = holder.current?.querySelector<HTMLElement>(
      `[data-bot-sidebar-chat="${CSS.escape(target.chat.chatId)}"]`
    )
    if (row || !revealing) {
      row?.scrollIntoView({ block: 'nearest' })
      last.current = jump
      jump.finish()
    }
  }, [jump, jumpId, nodes, bot, folds, views])
  if (!nav) {
    return null
  }
  const byId = new Map(views.map((v, i) => [v.chat.chatId, { v, fold: folds[i] }]))
  const { roots, children } = forest(views, nodes)
  function draw(view: View): React.ReactNode {
    const id = view.chat.chatId
    const node = nodes?.get(id)
    if (!node) {
      if (!id && view.chat.origin === 'home' && !view.foldable && !view.chat.unread) {
        return null
      }
      return render(view)
    }
    const workers = node.workers.filter(
      ({ worker }) => !worker.worktreeId || worker.dispatchId || worker.paneKey || worker.run
    )
    const shown = { ...node, workers }
    const lines = view.lines
    const foldable = view.foldable || !!workers.length || !!node.children.length || !!node.page
    const open = foldable && byId.get(id)?.fold !== 'folded'
    if (
      node.chat.origin === 'home' &&
      !foldable &&
      !node.status &&
      jumpId !== id &&
      !isFront(node.chat, front)
    ) {
      return null
    }
    const local = children(id)
    return (
      <div key={id}>
        <Branch node={shown} open={open} front={front}>
          {render({ ...view, lines, chat: node.chat, foldable, open })}
        </Branch>
        {open && local.length > 0 && (
          <div className="ml-4 flex flex-col gap-1 border-l">{local.map(draw)}</div>
        )}
      </div>
    )
  }
  return (
    <div ref={holder} className="flex min-w-0 flex-col gap-1 border-l">
      {roots.map(draw)}
    </div>
  )
}
