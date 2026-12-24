// The open item's top: number and title, when it was made, its status (and snooze) and its links. It
// stays at the top of the item's scroll the whole time (CSS sticky, nothing read on scroll), so the
// links are in view while the owner reads the activity or answers a question below.
import { useState } from 'react'
import { AlarmClock, Check, ChevronDown, Pencil } from 'lucide-react'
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
import {
  BOTS_ITEM_OWNER_EDIT_CAPABILITY,
  BOTS_ITEM_WAITING_CAPABILITY
} from '../../../../../shared/bot-runtime-capabilities'
import { BotItemEditDialog } from './BotItemEditDialog'
import { NativeChatMessageTimestamp } from '../../native-chat/messages/rows/NativeChatMessageTimestamp'
import { cn } from '@/lib/class-names'
import { BOT_ITEM_GUTTER } from './bot-item-gutter'
import { useBotItemOffline } from './bot-item-offline-context'

export function BotItemHeader({
  bot,
  item,
  chatTitle,
  deleted,
  onStatus,
  snoozing,
  headerRef
}: {
  bot: Bot
  item: BotItem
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
  const [editOpen, setEditOpen] = useState(false)
  const canEdit = !deleted && botHostTakes(bot, BOTS_ITEM_OWNER_EDIT_CAPABILITY)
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
          <div className="flex items-start justify-between gap-2">
            <h2
              data-bot-item-title=""
              title={item.title}
              className="line-clamp-2 min-w-0 flex-1 break-words text-[15px] font-semibold leading-[21px] text-foreground [@media(max-height:620px)]:line-clamp-1"
            >
              <span className="font-normal tabular-nums text-muted-foreground">
                {formatBotItemNumber(item.number)}
              </span>{' '}
              {item.title}
            </h2>
            {canEdit ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="h-6 shrink-0 gap-1 px-1.5 text-xs text-muted-foreground hover:text-foreground"
                onClick={() => setEditOpen(true)}
                aria-label={t('botTasks.edit.button', 'Edit task')}
              >
                <Pencil className="size-3" aria-hidden />
                <span>{t('common.edit', 'Edit')}</span>
              </Button>
            ) : null}
          </div>
          {canEdit ? (
            <BotItemEditDialog open={editOpen} onOpenChange={setEditOpen} bot={bot} item={item} />
          ) : null}
          <div className="mt-1 flex min-w-0 items-center gap-2">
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
              <BotItemStatusIcon status={status} />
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
