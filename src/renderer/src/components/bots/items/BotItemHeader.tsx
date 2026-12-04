// The open item's top: number and title, when and where it was made, its status (and snooze) and its links. It
// stays at the top of the item's scroll the whole time (CSS sticky, nothing read on scroll), so the
// links are in view while the owner reads the activity or answers a question below.
import { useEffect, useRef } from 'react'
import { AlarmClock, Check, ChevronDown, ExternalLink } from 'lucide-react'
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
import { BotItemLinkChips } from './BotItemLinkChips'
import { BotItemStatusIcon } from './BotItemStatusIcon'
import { BotItemSnoozeMenuItems, type BotItemSnoozing } from './BotItemSnooze'
import { formatBotItemSnoozeTime } from './bot-item-snooze-time'
import { botItemPickName, botItemStatusName } from './bot-item-status-name'
import { botHostTakes } from '../bot-host-capability'
import { BOTS_ITEM_WAITING_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import { NativeChatMessageTimestamp } from '../../native-chat/messages/rows/NativeChatMessageTimestamp'
import { cn } from '@/lib/class-names'
import { BOT_ITEM_GUTTER } from './bot-item-gutter'
import { openBotSession } from '../bot-session-open'
import type { BotItemChatTarget } from './bot-item-chat-target'

const BOT_ITEM_TITLE_CLAMP = 'line-clamp-2 break-words [@media(max-height:620px)]:line-clamp-1'

export function BotItemHeader({
  bot,
  item,
  chat,
  chatTitle,
  deleted,
  onStatus,
  snoozing,
  scrollRef
}: {
  bot: Bot
  item: BotItem
  /** Where the title opens; with no session, the title is plain text. */
  chat: BotItemChatTarget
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
  const { sessionId } = chat
  const title = (
    <>
      <span className="font-normal tabular-nums text-muted-foreground">
        {formatBotItemNumber(item.number)}
      </span>{' '}
      {item.title}
    </>
  )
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
          title={
            chat.gone && sessionId
              ? t('bots.items.chatDeletedFallback', 'Original chat was deleted. Opens Home Chat.')
              : item.title
          }
          className="text-[15px] font-semibold leading-[21px] text-foreground"
        >
          {sessionId ? (
            // The icon sits outside the clamped text so a two-line title never cuts it off.
            <span
              role="link"
              tabIndex={0}
              className="group/title inline-flex max-w-full cursor-pointer items-start gap-1 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() => openBotSession(bot, sessionId)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  openBotSession(bot, sessionId)
                }
              }}
            >
              <span
                className={cn(
                  BOT_ITEM_TITLE_CLAMP,
                  'min-w-0 underline-offset-2 group-hover/title:underline group-focus-visible/title:underline'
                )}
              >
                {title}
              </span>
              <ExternalLink
                aria-hidden
                className="mt-[4.5px] size-3 shrink-0 text-muted-foreground"
              />
            </span>
          ) : (
            <span className={BOT_ITEM_TITLE_CLAMP}>{title}</span>
          )}
        </h2>
        <div className="mt-1 flex min-w-0 items-center gap-2">
          <StatusMenu
            item={item}
            waiting={botHostTakes(bot, BOTS_ITEM_WAITING_CAPABILITY)}
            disabled={deleted}
            onStatus={onStatus}
            snoozing={snoozing}
          />
          {/* The date stays whole; the chat title truncates, and a narrow pane drops it (the title
              shows the number and opens the chat). */}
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
