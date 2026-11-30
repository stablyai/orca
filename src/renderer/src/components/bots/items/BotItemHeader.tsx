// The open item's top: its title, one muted line (number, chat, when it was made, and how many links,
// which jumps to them), and a snooze line. It stays at the top of the item's scroll the whole time (CSS
// sticky, nothing read on scroll); its status menu sits at the right of the back row above it.
import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import {
  AlarmClock,
  ArrowDown,
  Check,
  ChevronDown,
  ExternalLink,
  House,
  MessageSquare
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useNow } from '@/lib/window-activity/use-now'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import {
  botItemPickerStatuses,
  formatBotItemNumber,
  isBotItemSnoozed,
  isOpenBotItemStatus,
  type BotItem,
  type BotItemStatus
} from '../../../../../shared/bots/bot-items'
import { BotItemStatusIcon } from './BotItemStatusIcon'
import { BotItemSnoozeMenuItems, type BotItemSnoozing } from './BotItemSnooze'
import { formatBotItemSnoozeTime } from './bot-item-snooze-time'
import { botItemPickName, botItemStatusName } from './bot-item-status-name'
import { botHostTakes } from '../bot-host-capability'
import { BOTS_ITEM_WAITING_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import { NativeChatMessageTimestamp } from '../../native-chat/messages/rows/NativeChatMessageTimestamp'
import { cn } from '@/lib/class-names'
import { BOT_ITEM_GUTTER } from './bot-item-gutter'

export function BotItemHeader({
  bot,
  item,
  chatTitle,
  linkCount,
  deleted,
  onStatus,
  onOpenChat,
  onJumpToLinks,
  snoozing,
  statusSlot,
  scrollRef
}: {
  bot: Bot
  item: BotItem
  chatTitle: string
  /** The Links block's rows; "N links" jumps to it. */
  linkCount: number
  /** Gone from the host: its status can no longer change. */
  deleted: boolean
  onStatus: (to: BotItemStatus) => void
  onOpenChat: () => void
  onJumpToLinks: () => void
  snoozing: BotItemSnoozing
  /** The back row's right end, where the status menu goes; without one it gets a row of its own. */
  statusSlot?: HTMLElement | null
  /** The item's scroller: a control Tab reaches is scrolled clear of this header, not under it. */
  scrollRef: React.RefObject<HTMLDivElement | null>
}): React.JSX.Element {
  const t = useTranslate()
  const header = useRef<HTMLDivElement | null>(null)
  useScrollPaddingBelow(scrollRef, header)
  const now = useNow(60_000)
  const snoozed = isBotItemSnoozed(item, now)
  const status = (
    <StatusMenu
      item={item}
      waiting={botHostTakes(bot, BOTS_ITEM_WAITING_CAPABILITY)}
      disabled={deleted}
      onStatus={onStatus}
      snoozing={snoozing}
    />
  )
  const ChatIcon = item.chat.kind === 'home' ? House : MessageSquare
  const dot = (
    <span aria-hidden className="shrink-0">
      ·
    </span>
  )
  const created = !Number.isNaN(new Date(item.createdAt).getTime())
  return (
    <div
      ref={header}
      className={cn(
        'sticky top-0 z-10 flex shrink-0 flex-col border-b border-border/60 bg-sidebar pt-1 pb-2.5',
        BOT_ITEM_GUTTER
      )}
    >
      {statusSlot ? (
        createPortal(status, statusSlot)
      ) : statusSlot === undefined ? (
        <div className="-mr-1.5 mb-1 flex justify-end">{status}</div>
      ) : null}
      <h2
        title={item.title}
        className="line-clamp-2 break-words text-[15px] font-semibold leading-[21px] text-foreground [@media(max-height:620px)]:line-clamp-1"
      >
        {item.title}
      </h2>
      {/* Only the chat's name gives way; a narrow pane shows the time as its day (the full time on hover).
          The number and "N links" stay whole. */}
      <p className="mt-1 flex h-4 min-w-0 items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground @max-[300px]:gap-1">
        <span className="shrink-0 tabular-nums">{formatBotItemNumber(item.number)}</span>
        {dot}
        <button
          type="button"
          title={chatTitle}
          className="flex min-w-[58px] shrink-[100] items-center @max-[300px]:min-w-6 gap-1 rounded-sm outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 [&:hover>span]:underline"
          onClick={onOpenChat}
        >
          <ChatIcon className="size-3 shrink-0" />
          <span className="min-w-0 truncate underline-offset-2">{chatTitle}</span>
          <ExternalLink className="size-3 shrink-0 @max-[300px]:hidden" />
        </button>
        {created ? (
          <>
            {dot}
            <span className="flex shrink-0">
              <NativeChatMessageTimestamp
                timestamp={item.createdAt}
                className="text-muted-foreground @max-[360px]:hidden"
              />
              <NativeChatMessageTimestamp
                timestamp={item.createdAt}
                short
                className="hidden text-muted-foreground @max-[360px]:inline"
              />
            </span>
          </>
        ) : null}
        {linkCount > 0 ? (
          <>
            {dot}
            <button
              type="button"
              title={t('bots.items.view.goToLinks', 'Go to Links')}
              className="flex shrink-0 items-center gap-0.5 rounded-sm tabular-nums outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
              onClick={onJumpToLinks}
            >
              {t('bots.items.view.linkCount', '{{count}} links', {
                count: linkCount,
                defaultValue_one: '{{count}} link'
              })}
              <ArrowDown className="size-3 shrink-0" />
            </button>
          </>
        ) : null}
      </p>
      {snoozed && item.snoozedUntil !== null ? (
        <p className="mt-1 flex min-w-0 items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground @max-[300px]:gap-1">
          <AlarmClock className="size-3 shrink-0" />
          <span className="min-w-0 truncate">
            <span className="@max-[300px]:hidden">
              {t('bots.items.snooze.until', 'Snoozed until {{when}}', {
                when: formatBotItemSnoozeTime(item.snoozedUntil, now)
              })}
            </span>
            <span className="hidden @max-[300px]:inline">
              {t('bots.items.snooze.short', 'Snoozed · {{when}}', {
                when: formatBotItemSnoozeTime(item.snoozedUntil, now)
              })}
            </span>
          </span>
          {dot}
          <button
            type="button"
            disabled={deleted}
            className="shrink-0 rounded-sm underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:text-foreground focus-visible:underline focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
            onClick={() => snoozing.snooze([item], null)}
          >
            {t('bots.items.snooze.unsnooze', 'Unsnooze')}
          </button>
        </p>
      ) : null}
    </div>
  )
}

/** Keyboard focus and scroll-into-view stop below the header rather than under it. Measured when the
 *  header changes size, never on scroll. */
function useScrollPaddingBelow(
  scrollRef: React.RefObject<HTMLDivElement | null>,
  header: React.RefObject<HTMLDivElement | null>
): void {
  useEffect(() => {
    const root = scrollRef.current
    const node = header.current
    if (!root || !node || typeof ResizeObserver === 'undefined') {
      return
    }
    const previous = root.style.scrollPaddingTop
    const measure = (): void => {
      root.style.scrollPaddingTop = `${node.getBoundingClientRect().height}px`
    }
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    measure()
    return () => {
      observer.disconnect()
      root.style.scrollPaddingTop = previous
    }
  }, [scrollRef, header])
}

function StatusMenu({
  item,
  waiting,
  disabled,
  onStatus,
  snoozing
}: {
  item: BotItem
  /** The item's host has Waiting. */
  waiting: boolean
  disabled: boolean
  onStatus: (to: BotItemStatus) => void
  snoozing: BotItemSnoozing
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="xs"
          className="-mr-1.5 shrink-0 font-medium"
          disabled={disabled}
        >
          <BotItemStatusIcon status={item.status} />
          {botItemStatusName(item.status, t)}
          <ChevronDown className="size-3 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {botItemPickerStatuses(waiting).map((status) => (
          <DropdownMenuItem
            key={status}
            // Waiting again edits what it waits on.
            disabled={status === item.status && status !== 'waiting'}
            onSelect={() => onStatus(status)}
          >
            <span className="flex w-4 justify-center">
              <BotItemStatusIcon status={status} />
            </span>
            <span className="flex-1">{botItemPickName(status, t)}</span>
            {status === item.status ? <Check className="size-3" /> : null}
          </DropdownMenuItem>
        ))}
        {isOpenBotItemStatus(item.status) ? (
          <>
            <DropdownMenuSeparator />
            <BotItemSnoozeMenuItems items={[item]} snoozing={snoozing} />
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
