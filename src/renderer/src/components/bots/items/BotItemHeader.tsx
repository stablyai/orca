// The open item's top: number and title, when it was made, its status (and snooze) and its links. It
// stays at the top of the item's scroll the whole time (CSS sticky, nothing read on scroll), so the
// links are in view while the owner reads the activity or answers a question below.
import { BotItemCustomStatuses, StatusMarker } from './BotItemCustomStatuses'
import { updateBotReporting } from '../settings-view/bot-update-reporting'
import { callBotRpc } from '@/lib/bot-hosts'
import { botErrorMessage } from '../bot-presentation'
import { toast } from 'sonner'
import { useState } from 'react'
import { AlarmClock, Check, ChevronDown } from 'lucide-react'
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
import { BotItemLinkChips } from './BotItemLinkChips'
import { BotItemStatusIcon } from './BotItemStatusIcon'
import { BotItemSnoozeMenuItems, type BotItemSnoozing } from './BotItemSnooze'
import { formatBotItemSnoozeTime } from './bot-item-snooze-time'
import { botItemPickName, botItemStatusName } from './bot-item-status-name'
import { botHostTakes } from '../hosts/bot-host-capability'
import { BOTS_ITEM_WAITING_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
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
            title={item.title}
            className="line-clamp-2 break-words text-[15px] font-semibold leading-[21px] text-foreground [@media(max-height:620px)]:line-clamp-1"
          >
            <span className="font-normal tabular-nums text-muted-foreground">
              {formatBotItemNumber(item.number)}
            </span>{' '}
            {item.title}
          </h2>
          <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2">
            <StatusMenu
              bot={bot}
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
  bot,
  item,
  waiting,
  disabled,
  onStatus,
  snoozing
}: {
  item: BotItem
  bot: Bot
  /** The item's host has Waiting. */
  waiting: boolean
  disabled: boolean
  onStatus: (to: BotItemStatus) => void
  snoozing: BotItemSnoozing
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState(false)
  const current = bot.itemStatuses?.find((s) => s.key === item.customStatus)
  if (disabled && open) {
    setOpen(false)
  }
  return (
    <>
      <DropdownMenu open={!disabled && open} onOpenChange={(next) => setOpen(!disabled && next)}>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="xs" className="-ml-1.5 shrink-0" disabled={disabled}>
            {current ? (
              <StatusMarker color={current.color} icon={current.icon} />
            ) : (
              <BotItemStatusIcon status={item.status} />
            )}
            <span className="max-w-40 truncate">
              {current?.name ?? item.customStatus ?? botItemStatusName(item.status, t)}
            </span>
            <ChevronDown className="size-3 text-muted-foreground" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {botItemPickerStatuses(waiting).map((status) => (
            <DropdownMenuItem
              key={status}
              // Waiting again edits what it waits on.
              disabled={
                disabled || (!item.customStatus && status === item.status && status !== 'waiting')
              }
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
              {!item.customStatus && status === item.status ? <Check className="size-3" /> : null}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          {bot.itemStatuses
            ?.filter((s) => !s.archived)
            .map((s) => (
              <DropdownMenuItem
                key={s.key}
                disabled={
                  disabled ||
                  s.key === item.customStatus ||
                  item.status === 'needs_you' ||
                  Boolean(item.waitingAsk)
                }
                onSelect={() => {
                  void callBotRpc(bot, 'bots.items.owner.status', {
                    botId: bot.id,
                    items: [item.uid],
                    status: { custom: s.key }
                  }).catch((error: unknown) => toast.error(botErrorMessage(error)))
                }}
              >
                <StatusMarker color={s.color} icon={s.icon} />
                <span className="max-w-48 flex-1 truncate">{s.name}</span>
                {s.key === item.customStatus ? <Check className="size-3" /> : null}
              </DropdownMenuItem>
            ))}
          <DropdownMenuItem disabled={disabled} onSelect={() => setEditing(true)}>
            {t('bots.items.custom.title', 'Manage statuses')}
          </DropdownMenuItem>
          {isOpenBotItemStatus(item.status) ? (
            <>
              <DropdownMenuSeparator />
              <BotItemSnoozeMenuItems items={[item]} snoozing={snoozing} disabled={disabled} />
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {editing && !disabled ? (
        <BotItemCustomStatuses
          key={bot.id}
          botId={bot.id}
          initial={bot.itemStatuses ?? []}
          close={() => setEditing(false)}
          save={async (itemStatuses, expectedItemStatuses) =>
            Boolean(await updateBotReporting(bot, { itemStatuses, expectedItemStatuses }))
          }
        />
      ) : null}
    </>
  )
}
