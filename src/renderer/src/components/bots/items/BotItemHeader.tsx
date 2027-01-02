// The open item's top: number and title, when it was made, its status (and snooze) and its links. It
// stays at the top of the item's scroll the whole time (CSS sticky, nothing read on scroll), so the
// links are in view while the owner reads the activity or answers a question below.
import { useRef, useState } from 'react'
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
} from '../../../../../shared/bots/items/bot-items'
import { BotItemLinkChips } from './links/BotItemLinkChips'
import { BotItemStatusIcon } from './status/BotItemStatusIcon'
import { BotItemSnoozeMenuItems, type BotItemSnoozing } from './status/BotItemSnooze'
import { formatBotItemSnoozeTime } from './status/bot-item-snooze-time'
import { botItemPickName, botItemStatusName } from './status/bot-item-status-name'
import { botHostTakes } from '../hosts/bot-host-capability'
import { BOTS_ITEM_WAITING_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import { NativeChatMessageTimestamp } from '../../native-chat/messages/rows/NativeChatMessageTimestamp'
import { cn } from '@/lib/class-names'
import { BOT_ITEM_GUTTER } from './bot-item-gutter'
import { useBotItemOffline } from './bot-item-offline-context'
import type { BotItemChatTarget } from './opening/bot-item-chat-target'
import { useOpenBotItemChat } from './opening/use-open-bot-item-chat'

const BOT_ITEM_TITLE_CLAMP = 'line-clamp-2 break-words [@media(max-height:620px)]:line-clamp-1'

export function BotItemHeader({
  bot,
  item,
  chat,
  chatTitle,
  deleted,
  onStatus,
  snoozing,
  headerRef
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
  /** The header's element: its scroller keeps what Tab reaches clear of it (useScrollPaddingBelow). */
  headerRef: React.RefObject<HTMLDivElement | null>
}): React.JSX.Element {
  const t = useTranslate()
  const offline = useBotItemOffline()
  const now = useNow(60_000)
  const snoozed = isBotItemSnoozed(item, now)
  const openItemChat = useOpenBotItemChat(bot, item, chat)
  const openChat = offline ? null : openItemChat
  const selectedAtPress = useRef('')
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
      ref={headerRef}
      className={cn(
        'sticky top-0 z-10 flex shrink-0 flex-col gap-3 border-b border-border/60 bg-[var(--bot-item-surface,var(--sidebar))] pt-1 pb-2',
        BOT_ITEM_GUTTER
      )}
    >
      <fieldset disabled={offline} className="contents">
        <div>
          <h2
            data-bot-item-title=""
            title={
              chat.gone && openChat
                ? t('bots.items.chatDeletedFallback', 'Original chat was deleted. Opens Home Chat.')
                : item.title
            }
            className="text-[15px] font-semibold leading-[21px] text-foreground"
          >
            {openChat ? (
              // The icon sits outside the clamped text so a two-line title never cuts it off.
              <span
                role="link"
                tabIndex={0}
                className="group/title inline-flex max-w-full cursor-pointer items-start gap-1 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onMouseDown={() => {
                  selectedAtPress.current = window.getSelection()?.toString() ?? ''
                }}
                onClick={() => {
                  // A drag selects the title. A click on text already selected still opens the chat.
                  const selected = window.getSelection()?.toString()
                  if (!selected || selected === selectedAtPress.current) {
                    openChat()
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    openChat()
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
          <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2">
            <StatusMenu
              item={item}
              waiting={botHostTakes(bot, BOTS_ITEM_WAITING_CAPABILITY)}
              disabled={deleted || offline}
              onStatus={onStatus}
              snoozing={snoozing}
            />
            <NativeChatMessageTimestamp
              timestamp={item.createdAt}
              className="shrink-0 text-muted-foreground"
            />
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
                disabled={deleted || offline}
                onClick={() => {
                  if (!offline) {
                    snoozing.snooze([item], null)
                  }
                }}
              >
                {t('bots.items.snooze.unsnooze', 'Unsnooze')}
              </Button>
            </div>
          ) : null}
        </div>
        <BotItemLinkChips bot={bot} links={item.links} chat={chatTitle} />
      </fieldset>
    </div>
  )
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
  const [open, setOpen] = useState(false)
  if (disabled && open) {
    setOpen(false)
  }
  return (
    <DropdownMenu open={!disabled && open} onOpenChange={(next) => setOpen(!disabled && next)}>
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
            disabled={disabled || (status === item.status && status !== 'waiting')}
            onSelect={() => {
              if (!disabled) {
                onStatus(status)
              }
            }}
          >
            <span className="flex w-4 justify-center">
              <BotItemStatusIcon status={status} size="menu" />
            </span>
            <span className="flex-1">{botItemPickName(status, t)}</span>
            {status === item.status ? <Check className="size-3" /> : null}
          </DropdownMenuItem>
        ))}
        {isOpenBotItemStatus(item.status) ? (
          <>
            <DropdownMenuSeparator />
            <BotItemSnoozeMenuItems items={[item]} snoozing={snoozing} disabled={disabled} />
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
