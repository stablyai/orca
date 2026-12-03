// The open item's top: number and title, when and where it was made, its status (and snooze) and its links. It
// stays at the top of the item's scroll the whole time (CSS sticky, nothing read on scroll), so the
// links are in view while the owner reads the activity or answers a question below.
import { useEffect, useRef, useState } from 'react'
import { AlarmClock, Check, ChevronDown } from 'lucide-react'
import { toast } from 'sonner'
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
  BOT_ITEM_PRIORITIES,
  botItemPickerStatuses,
  botItemPriorityName,
  formatBotItemNumber,
  isBotItemSnoozed,
  isOpenBotItemStatus,
  type BotItem,
  type BotItemPriority,
  type BotItemStatus
} from '../../../../../shared/bots/bot-items'
import { callBotRpc } from '@/lib/bot-hosts'
import { botErrorMessage } from '../bot-presentation'
import { BotItemLinkChips } from './BotItemLinkChips'
import { BotItemStatusIcon } from './BotItemStatusIcon'
import { BotItemSnoozeMenuItems, type BotItemSnoozing } from './BotItemSnooze'
import { formatBotItemSnoozeTime } from './bot-item-snooze-time'
import { botItemPickName, botItemStatusName } from './bot-item-status-name'
import { botHostTakes } from '../bot-host-capability'
import {
  BOTS_ITEM_PRIORITY_CAPABILITY,
  BOTS_ITEM_WAITING_CAPABILITY
} from '../../../../../shared/bot-runtime-capabilities'
import { NativeChatMessageTimestamp } from '../../native-chat/messages/rows/NativeChatMessageTimestamp'
import { cn } from '@/lib/class-names'
import { BOT_ITEM_GUTTER } from './bot-item-gutter'

export function BotItemHeader({
  bot,
  item,
  chatTitle,
  deleted,
  onStatus,
  snoozing,
  scrollRef
}: {
  bot: Bot
  item: BotItem
  chatTitle: string
  /** Gone from the host: its status can no longer change. */
  deleted: boolean
  onStatus: (to: BotItemStatus) => void
  snoozing: BotItemSnoozing
  /** The item's scroller: a control Tab reaches is scrolled clear of this header, not under it. */
  scrollRef: React.RefObject<HTMLDivElement | null>
}): React.JSX.Element {
  const t = useTranslate()
  const header = useRef<HTMLDivElement | null>(null)
  useScrollPaddingBelow(scrollRef, header)
  const now = useNow(60_000)
  const snoozed = isBotItemSnoozed(item, now)
  const canSetPriority = botHostTakes(bot, BOTS_ITEM_PRIORITY_CAPABILITY)
  const setPriority = (priority: BotItemPriority | null): Promise<void> =>
    callBotRpc(bot, 'bots.items.owner.priority', { items: [item.uid], priority })
      .then(() => undefined)
      .catch((error: unknown) => {
        toast.error(botErrorMessage(error))
      })
  return (
    <div
      ref={header}
      className={cn(
        'sticky top-0 z-10 flex shrink-0 flex-col gap-1.5 border-b border-border/60 bg-[var(--bot-item-surface,var(--sidebar))] pt-1 pb-2',
        BOT_ITEM_GUTTER
      )}
    >
      <div>
        <h2
          title={item.title}
          className="line-clamp-2 break-words text-[15px] font-semibold leading-[21px] text-foreground [@media(max-height:620px)]:line-clamp-1"
        >
          <span className="font-normal tabular-nums text-muted-foreground">
            {formatBotItemNumber(item.number)}
          </span>{' '}
          {item.title}
        </h2>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <StatusMenu
            item={item}
            waiting={botHostTakes(bot, BOTS_ITEM_WAITING_CAPABILITY)}
            disabled={deleted}
            onStatus={onStatus}
            snoozing={snoozing}
          />
          {canSetPriority || item.priority ? (
            <BotItemPriorityMenu
              priority={item.priority ?? null}
              disabled={deleted || !canSetPriority}
              onPriority={setPriority}
            />
          ) : null}
          {/* The date stays whole; the chat title truncates, and a narrow pane drops it (the title's
              number and the Chat row already say both). */}
          <p className="flex min-w-0 gap-1 text-xs text-muted-foreground">
            <span className="min-w-0 truncate @max-[360px]:hidden">
              {t('bots.items.view.subWhere', 'Item {{number}} · {{chat}}', {
                number: item.number,
                chat: chatTitle
              })}
              {Number.isNaN(new Date(item.createdAt).getTime()) ? null : ' ·'}
            </span>
            <NativeChatMessageTimestamp
              timestamp={item.createdAt}
              className="shrink-0 text-muted-foreground"
            />
          </p>
        </div>
        {snoozed && item.snoozedUntil !== null ? (
          <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <AlarmClock className="size-3 shrink-0" />
            <span className="min-w-0 truncate">
              {t('bots.items.snooze.until', 'Snoozed until {{when}}', {
                when: formatBotItemSnoozeTime(item.snoozedUntil, now)
              })}
            </span>
            <Button
              variant="outline"
              size="xs"
              className="ml-auto h-[22px]"
              disabled={deleted}
              onClick={() => snoozing.snooze([item], null)}
            >
              {t('bots.items.snooze.unsnooze', 'Unsnooze')}
            </Button>
          </div>
        ) : null}
      </div>
      <BotItemLinkChips bot={bot} links={item.links} chat={chatTitle} />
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
      // offsetHeight is immune to ancestor transform animations (e.g. popover zoom-in-95).
      root.style.scrollPaddingTop = `${node.offsetHeight}px`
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
        <Button variant="ghost" size="xs" className="-ml-1.5 shrink-0" disabled={disabled}>
          <BotItemStatusIcon status={item.status} />
          {botItemStatusName(item.status, t)}
          <ChevronDown className="size-3 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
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

function priorityBarCount(priority: Exclude<BotItemPriority, 'urgent'>): number {
  switch (priority) {
    case 'high':
      return 3
    case 'medium':
      return 2
    case 'low':
      return 1
  }
}

export function BotItemPriorityIcon({
  priority,
  className,
  labeled = false
}: {
  priority: BotItemPriority | null | undefined
  className?: string
  /** Announce and title the icon (used on list rows where no text label sits beside it). */
  labeled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const label = botItemPriorityName(priority, t)
  const title = labeled ? label : undefined
  const srOnly = labeled ? (
    <span className="sr-only">
      {t('bots.items.priority.value', 'Priority: {{priority}}', { priority: label })}
    </span>
  ) : null

  if (priority === 'urgent') {
    return (
      <span
        title={title}
        aria-hidden={labeled ? undefined : true}
        className={cn(
          'inline-flex size-3.5 shrink-0 items-center justify-center rounded-[3px] bg-destructive text-destructive-foreground',
          className
        )}
      >
        <svg
          aria-hidden
          viewBox="0 0 16 16"
          className="size-3 text-destructive-foreground"
          fill="currentColor"
        >
          <rect x="7" y="3" width="2" height="6.25" rx="1" />
          <circle cx="8" cy="12" r="1.25" />
        </svg>
        {srOnly}
      </span>
    )
  }

  if (!priority) {
    return (
      <span
        title={title}
        aria-hidden={labeled ? undefined : true}
        className={cn(
          'inline-flex size-3.5 shrink-0 items-center justify-center text-muted-foreground/65',
          className
        )}
      >
        <svg aria-hidden viewBox="0 0 16 16" className="size-full text-current" fill="currentColor">
          <rect x="2" y="7.25" width="3" height="1.5" rx="0.75" />
          <rect x="6.5" y="7.25" width="3" height="1.5" rx="0.75" />
          <rect x="11" y="7.25" width="3" height="1.5" rx="0.75" />
        </svg>
        {srOnly}
      </span>
    )
  }

  const activeBars = priorityBarCount(priority)
  const tone =
    priority === 'high'
      ? 'text-foreground/85'
      : priority === 'medium'
        ? 'text-foreground/70'
        : 'text-muted-foreground'

  return (
    <span
      title={title}
      aria-hidden={labeled ? undefined : true}
      className={cn('inline-flex size-3.5 shrink-0 items-center justify-center', tone, className)}
    >
      <svg aria-hidden viewBox="0 0 16 16" className="size-full text-current" fill="currentColor">
        {[1, 2, 3].map((bar) => {
          const height = bar === 1 ? 4.5 : bar === 2 ? 8 : 11.5
          const x = bar === 1 ? 2 : bar === 2 ? 6.625 : 11.25
          return (
            <rect
              key={bar}
              x={x}
              y={14.5 - height}
              width="2.75"
              height={height}
              rx="0.8"
              opacity={bar <= activeBars ? 1 : 0.24}
            />
          )
        })}
      </svg>
      {srOnly}
    </span>
  )
}

export function BotItemPriorityMenu({
  priority,
  disabled,
  onPriority
}: {
  priority: BotItemPriority | null
  disabled: boolean
  onPriority: (next: BotItemPriority | null) => Promise<void> | void
}): React.JSX.Element {
  const t = useTranslate()
  const [pending, setPending] = useState(false)
  const pick = (next: BotItemPriority | null): void => {
    if (next === priority || pending) {
      return
    }
    setPending(true)
    void Promise.resolve(onPriority(next)).finally(() => setPending(false))
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="xs"
          data-bot-item-priority-trigger=""
          className={cn('shrink-0', !priority && 'text-muted-foreground')}
          disabled={disabled || pending}
          aria-label={t('bots.items.priority.value', 'Priority: {{priority}}', {
            priority: botItemPriorityName(priority, t)
          })}
        >
          <BotItemPriorityIcon priority={priority} />
          {priority ? botItemPriorityName(priority, t) : t('bots.items.field.priority', 'Priority')}
          <ChevronDown className="size-3 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {BOT_ITEM_PRIORITIES.map((level) => (
          <DropdownMenuItem key={level} disabled={priority === level} onSelect={() => pick(level)}>
            <span className="flex w-4 justify-center">
              <BotItemPriorityIcon priority={level} />
            </span>
            <span className="flex-1">{botItemPriorityName(level, t)}</span>
            {priority === level ? <Check className="size-3" /> : null}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={priority === null} onSelect={() => pick(null)}>
          <span className="flex w-4 justify-center">
            <BotItemPriorityIcon priority={null} />
          </span>
          <span className="flex-1">{botItemPriorityName(null, t)}</span>
          {priority === null ? <Check className="size-3" /> : null}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
