// One chat in the Chats tab: one folded row; its chevron shows the workers it started, capped and stepped.
import { Fragment, useId } from 'react'
import { activeBotChatWorkerState } from '#shared/bots/chats/bot-chat-row'
import { workerDockWorkerCount } from '@/components/native-chat/tools/tasks/dock/worker-dock-labels'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { cn } from '@/lib/class-names'
import { useNowSnapshot } from '@/lib/window-activity/use-now'
import { useBotUsageLimitStopIndex } from '../core/use-bot-usage-limit-stops'
import { UsageLimitStopMark } from '../core/BotUsageLimitMark'
import { usageLimitStopText } from '../../../../../shared/bots/core/bot-usage-limit-stop'
import type { Bot } from '../../../../../shared/bot-types'
import {
  CHAT_TREE_CAPS,
  botChatTreeWorkerIsWorking,
  chatFoldCounts,
  chatFoldSummary,
  chatWaitingCount,
  isConnectorChatOrigin,
  type BotChatTreeChat
} from '#shared/bots/chat-tree/bot-chat-tree'
import {
  CHATS_TAB_FIRST_WORKERS,
  botChatPlace,
  chatsTabWorkers
} from '../../../../../shared/bots/chat-tree/bot-chat-tree-view'
import { shownRowCount } from '../../../../../shared/list-overflow'
import { CONNECTOR_SOURCE_NAMES } from '../../../../../shared/connectors/external-conversation-link'
import { BotChatStatusSlot, useBotChatLabel } from '../chats/BotChatOriginIcon'
import { BotChatPaging, BotChatRowEnd } from './BotChatRowControls'
import { BotChatTreeWorkerRow, WorkerStateIcon } from './BotChatTreeWorkerRow'
import { BotChatContextMenu, BotChatMoreButton, botChatHasMenu } from './BotChatRowMenu'
import { openWorkspaceChatRow } from '../chats/bot-session-open'

function replyStatus(t: ReturnType<typeof useTranslate>, chat: BotChatTreeChat): string {
  return chat.waitsOnBackground
    ? t('bots.activity.waitsOnBackground', 'Waiting on its background task')
    : t('bots.chats.replying', 'Replying…')
}

/** A chat's second line in the picker, or just its preview when live state is shown elsewhere. */
export function BotChatLine({
  bot,
  chat,
  folded,
  liveAtEnd = false,
  hidePerson = false
}: {
  bot: Bot
  chat: BotChatTreeChat
  folded: boolean
  liveAtEnd?: boolean
  /** A person is picked, so every row is theirs and none names them. */
  hidePerson?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const stop = useBotUsageLimitStopIndex().bySession.get(chat.chatId)
  if (liveAtEnd) {
    return <BotChatPreview bot={bot} chat={chat} hidePerson={hidePerson} />
  }
  if (chat.live === 'replying') {
    return <>{replyStatus(t, chat)}</>
  }
  const place = botChatPlace(chat)
  if (stop && chat.live === 'idle') {
    return <>{[place, usageLimitStopText(t, stop)].filter(Boolean).join(' · ')}</>
  }
  if (chat.live === 'needs-you') {
    return (
      <>
        {place ? `${place} · ` : null}
        <span className="text-foreground">{t('bots.chats.waiting', 'Waiting for you')}</span>
      </>
    )
  }
  const counts = folded ? chatFoldCounts(chat) : null
  if (counts) {
    return <>{chatFoldSummary(t, counts)}</>
  }
  return <BotChatPreview bot={bot} chat={chat} hidePerson={hidePerson} />
}

/** Where the chat is, whose it is, when it closed, and the last thing said; every row has a line. */
function BotChatPreview({
  bot,
  chat,
  hidePerson,
  status
}: {
  bot: Bot
  chat: BotChatTreeChat
  hidePerson: boolean
  status?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const closed = chat.closedAt
    ? t('bots.chats.closedOn', 'closed {{date}}', {
        date: uiDateTimeFormat({ month: 'short', day: 'numeric' }).format(chat.closedAt)
      })
    : null
  const preview =
    chat.preview ??
    (status
      ? null
      : chat.origin === 'home'
        ? t('bots.chats.sayHi', 'Say hi to {{name}}', { name: bot.name })
        : chat.live === 'idle'
          ? t('bots.chats.noMessages', 'No messages yet')
          : null)
  // A teammate's Home is titled by their name already.
  const person = hidePerson || chat.homeOf ? null : (chat.person?.name ?? null)
  const parts: { key: string; node: React.ReactNode }[] = [
    { key: 'status', node: status },
    { key: 'place', node: botChatPlace(chat) },
    {
      key: 'person',
      node: person ? <span className="text-foreground/80">{person}</span> : null
    },
    { key: 'closed', node: closed },
    { key: 'preview', node: preview }
  ].filter((part) => part.node)
  return (
    <>
      {parts.map((part, index) => (
        <Fragment key={part.key}>
          {index > 0 ? ' · ' : null}
          {part.node}
        </Fragment>
      ))}
    </>
  )
}

const META =
  'flex shrink-0 items-center gap-1.5 text-2xs text-muted-foreground tabular-nums @max-[17rem]:gap-1'

/** The preview line's end, independent of whether the chat itself is replying. */
function ChatRowWork({ chat }: { chat: BotChatTreeChat }): React.JSX.Element | null {
  const t = useTranslate()
  const waiting = chatWaitingCount(chat)
  const { byWorkspace } = useBotUsageLimitStopIndex()
  // A worker stopped on its limit counts as stopped, not running; one asking the owner still waits.
  const stoppedWorkers = [...chat.running, ...chat.finished].filter(
    (worker) =>
      worker.state !== 'needs-you' && worker.worktreeId && byWorkspace.has(worker.worktreeId)
  )
  const stopped = stoppedWorkers.map((worker) => byWorkspace.get(worker.worktreeId!)!)
  let running = 0
  let pending = 0
  // Older hosts can omit some rows. Keep their count and other work distinct from linked workers.
  let other = chat.runningTotal - chat.running.length
  for (const worker of chat.running) {
    if (worker.worktreeId && byWorkspace.has(worker.worktreeId)) {
      continue
    }
    const state = activeBotChatWorkerState(worker)
    if (state === 'running') {
      running++
    } else if (state === 'asking-bot' || state === 'waiting-on-background') {
      pending++
    } else if (botChatTreeWorkerIsWorking(worker)) {
      other++
    }
  }
  const count = running || pending
  if (waiting + count + other + stopped.length > 0) {
    const waitingLabel = t('bots.chats.needsYouCount', '{{count}} needs you', { count: waiting })
    const workerLabel = running
      ? t('bots.chats.workersRunning', '{{count}} workers running', {
          count,
          defaultValue_one: '{{count}} worker running'
        })
      : t('bots.chats.workersWaiting', '{{count}} workers waiting', {
          count,
          defaultValue_one: '{{count}} worker waiting'
        })
    return (
      <span className="flex shrink-0 items-center gap-2 @max-[17rem]:gap-1.5">
        {stopped.length > 0 ? (
          <span className={cn(META, 'text-status-warning-text')}>
            <UsageLimitStopMark stop={stopped[0]!} />
            <span aria-hidden>{stopped.length}</span>
            <span className="sr-only">
              {t('bots.usageLimit.stoppedCount', '{{count}} stopped', { count: stopped.length })}
            </span>
          </span>
        ) : null}
        {waiting > 0 ? (
          <span className={META}>
            <span
              role="img"
              aria-label={waitingLabel}
              className="block size-[7px] rounded-full bg-agent-question"
            />
            <span aria-hidden className="text-agent-question-text">
              <span className="@max-[21rem]:hidden">{waitingLabel}</span>
              <span className="hidden @max-[21rem]:inline">{waiting}</span>
            </span>
          </span>
        ) : null}
        {other > 0 ? (
          <span className={META}>
            <WorkerStateIcon state="running" />
            <span className={count ? 'sr-only' : '@max-[21rem]:sr-only'}>
              {t('bots.chats.runningCount', '{{count}} running', { count: other })}
            </span>
            <span aria-hidden className={count ? undefined : 'hidden @max-[21rem]:inline'}>
              {other}
            </span>
          </span>
        ) : null}
        {count > 0 ? (
          <span className={cn(META, 'text-foreground')}>
            <WorkerStateIcon state={running ? 'running' : 'asking-bot'} />
            <span className="@max-[17rem]:sr-only">{workerLabel}</span>
            <span aria-hidden className="hidden @max-[17rem]:inline">
              {other && (waiting || stopped.length) ? count : workerDockWorkerCount(t, count)}
            </span>
          </span>
        ) : null}
      </span>
    )
  }
  return null
}

export function BotChatTreeGroup({
  bot,
  workspaceId,
  chat,
  unfolded,
  limit = CHATS_TAB_FIRST_WORKERS,
  onFold,
  loadMore,
  hidePerson = false,
  underNewerRun = false
}: {
  bot: Bot
  workspaceId?: string
  chat: BotChatTreeChat
  hidePerson?: boolean
  /** The panel's own fold, apart from the sidebar's; null for a search's chat hit, which lists no workers. */
  unfolded: boolean | null
  limit?: number
  onFold: (open: boolean, limit: number) => void
  loadMore: (chatId: string) => void
  /** An older run in its newest run's open fold, whose icon stands for it. */
  underNewerRun?: boolean
}): React.JSX.Element {
  const intlLocale = useIntlLocale()
  const t = useTranslate()
  const age = useNowSnapshot(60_000, (now) =>
    chat.lastActiveAt > 0 ? formatUiShortTimeAgo(chat.lastActiveAt, intlLocale, now) : null
  )
  const stopIndex = useBotUsageLimitStopIndex()
  const stop = stopIndex.bySession.get(chat.chatId)
  const status =
    chat.live === 'replying' ? (
      replyStatus(t, chat)
    ) : chat.live === 'needs-you' ? (
      <span className="text-agent-question-text">{t('bots.chats.waiting', 'Waiting for you')}</span>
    ) : stop ? (
      <span className="text-status-warning-text">{usageLimitStopText(t, stop)}</span>
    ) : null
  const foldable = unfolded !== null && chat.runningTotal + chat.finishedTotal > 0
  const open = foldable && unfolded === true
  const { workers, more, read } = chatsTabWorkers(chat, limit)
  const source = isConnectorChatOrigin(chat.origin) ? CONNECTOR_SOURCE_NAMES[chat.origin] : null
  // A side chat has no title until its first turn.
  const title = chat.title || t('bots.chats.untitled', 'New chat')
  const chatName = [source, title].filter(Boolean).join(' · ')
  const label = useBotChatLabel(chat, title)
  const workId = useId()
  const toggleFold = (): void => {
    if (!open && read) {
      loadMore(chat.chatId)
    }
    onFold(!open, limit)
  }
  const showMore = (): void => {
    const next = limit + CHAT_TREE_CAPS.step
    if (chatsTabWorkers(chat, next).read) {
      loadMore(chat.chatId)
    }
    onFold(true, next)
  }
  // A press only opens the chat, the open one too; the chevron alone folds. A double-click opens once.
  const pressRow = (event: { detail: number }): void => {
    if (event.detail <= 1) {
      openWorkspaceChatRow(bot, chat, workspaceId)
    }
  }
  return (
    <div className="flex flex-col">
      <BotChatContextMenu
        bot={bot}
        chat={chat}
        onOpen={() => openWorkspaceChatRow(bot, chat, workspaceId)}
      >
        <div className="group/bot-chat relative flex w-full min-w-0 items-start gap-2 rounded-md px-2 py-1.5 hover:bg-accent has-focus-visible:bg-accent has-[[data-chat-menu]_[data-state=open]]:bg-accent">
          <button
            type="button"
            aria-label={[label, chat.unread ? t('bots.chats.unread', 'Unread') : null]
              .filter(Boolean)
              .join(' · ')}
            aria-describedby={workId}
            className="absolute inset-0 cursor-pointer rounded-md focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            onClick={pressRow}
            // A held key repeats its click; it must not open the chat again and again.
            onKeyDown={(event) => {
              if (event.repeat) {
                event.preventDefault()
              }
            }}
          />
          {underNewerRun && !stop ? (
            <span className="w-4 shrink-0" />
          ) : (
            <BotChatStatusSlot
              chat={chat}
              stop={stop ?? null}
              className="h-5 w-4 cursor-pointer"
              iconClassName="size-3.5"
              onClick={pressRow}
            />
          )}
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-1.5">
              <span
                className={cn(
                  'min-w-0 truncate text-[13px] font-medium text-foreground',
                  chat.unread && 'font-semibold'
                )}
              >
                {title}
              </span>
              {chat.unseen ? (
                <span className="shrink-0 rounded border border-input px-1 text-[10px] leading-[14px] font-semibold text-foreground">
                  {t('bots.chats.newTag', 'New')}
                </span>
              ) : null}
              <BotChatRowEnd
                className="-my-0.5 ml-auto"
                text={age}
                fold={foldable ? { open, name: title, onToggle: toggleFold } : null}
                menu={
                  botChatHasMenu(chat) ? (
                    <BotChatMoreButton
                      bot={bot}
                      chat={chat}
                      onOpen={() => openWorkspaceChatRow(bot, chat, workspaceId)}
                    />
                  ) : null
                }
              />
            </span>
            <span className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-2xs text-muted-foreground">
                <BotChatPreview bot={bot} chat={chat} hidePerson={hidePerson} status={status} />
              </span>
              <span id={workId} className="contents">
                <ChatRowWork chat={chat} />
              </span>
            </span>
          </span>
        </div>
      </BotChatContextMenu>
      {open ? (
        <div className="mb-1 ml-6 flex flex-col @max-[240px]:ml-3.5">
          {workers.map((worker) => (
            <BotChatTreeWorkerRow key={worker.key} bot={bot} worker={worker} chat={chatName} />
          ))}
          <BotChatPaging
            more={
              more > 0
                ? [
                    {
                      label: t('bots.chats.showMoreCount', 'Show {{count}} more', {
                        count: shownRowCount(more, CHAT_TREE_CAPS.step)
                      }),
                      onClick: showMore
                    }
                  ]
                : []
            }
            onFewer={
              limit > CHATS_TAB_FIRST_WORKERS ? () => onFold(true, CHATS_TAB_FIRST_WORKERS) : null
            }
            className="py-1 pl-5 text-xs"
          />
        </div>
      ) : null}
    </div>
  )
}
