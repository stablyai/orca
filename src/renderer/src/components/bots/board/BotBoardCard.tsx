import { memo } from 'react'
import { Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { cn } from '@/lib/class-names'
import type { Bot } from '#shared/bot-types'
import { BOTS_ITEM_WAITING_CAPABILITY } from '#shared/bot-runtime-capabilities'
import {
  botItemActivityAt,
  botItemPickerStatuses,
  formatBotItemNumber,
  isBotItemSnoozed,
  isOpenBotItemStatus,
  type BotItem,
  type BotItemStatus
} from '#shared/bots/items/bot-items'
import { botItemQuestionLine } from '#shared/bots/items/bot-item-ask'
import type { BotItemSearchMatch } from '#shared/bots/items/bot-items-search'
import { BotAvatar } from '../avatars/BotAvatar'
import { botHostTakes } from '../hosts/bot-host-capability'
import { BotItemHoverCard } from '../items/list/BotItemHoverCard'
import { botItemWaitingCard } from '../items/list/bot-item-waiting-card'
import { BotItemSnoozeMenuItems, type BotItemSnoozing } from '../items/status/BotItemSnooze'
import { BotItemStatusIcon } from '../items/status/BotItemStatusIcon'
import { formatBotItemSnoozeTime } from '../items/status/bot-item-snooze-time'
import { botItemPickName, botItemStatusName } from '../items/status/bot-item-status-name'
import { BotRowHoverCard } from '../panel/BotPanelRow'
import { BotSearchMarkedText } from '../sidebar/rows/BotSearchResultRow'

export type BotBoardCardActions = {
  onOpen: (item: BotItem) => void
  onStatus: (item: BotItem, to: BotItemStatus) => void
  snoozing: BotItemSnoozing
}

export const BotBoardCard = memo(function BotBoardCard({
  bot,
  item,
  stale,
  unseen,
  open,
  now,
  match,
  actions
}: {
  bot: Bot
  item: BotItem
  stale: boolean
  unseen: boolean
  /** Its details show beside the board. */
  open: boolean
  now: number
  match: BotItemSearchMatch | undefined
  actions: BotBoardCardActions
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const closed = !isOpenBotItemStatus(item.status)
  const snoozed = isBotItemSnoozed(item, now)
  const quiet = stale || snoozed
  const question = !quiet && item.status === 'needs_you' ? item.question : null
  const wait = !snoozed && item.status === 'waiting' ? item.wait : null
  const waitingCard = wait ? botItemWaitingCard(item, now, t, formatBotItemSnoozeTime) : null
  const snippet = question
    ? botItemQuestionLine(question.text)
    : (waitingCard?.heading ?? wait?.text ?? null)
  // Only where it says more than the card does.
  const details = Boolean(question || waitingCard?.note || item.descriptionSnippet)
  return (
    <div
      role="listitem"
      data-bot-board-item={item.uid}
      className={cn(
        'relative flex flex-col gap-1 rounded-lg border border-border bg-card p-2.5 text-card-foreground hover:border-muted-foreground/35 has-[[data-bot-board-open]:focus-visible]:ring-1 has-[[data-bot-board-open]:focus-visible]:ring-ring',
        open && 'border-ring hover:border-ring'
      )}
    >
      <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <StatusMenu
          item={item}
          quiet={quiet}
          waiting={botHostTakes(bot, BOTS_ITEM_WAITING_CAPABILITY)}
          actions={actions}
        />
        <BotAvatar bot={bot} className="size-4 shrink-0 rounded-full text-[9px]" />
        <span className="min-w-0 truncate" title={bot.name}>
          {bot.name}
        </span>
        <span className="shrink-0 tabular-nums">
          {match && match.numberRanges.length > 0 ? (
            <BotSearchMarkedText
              text={formatBotItemNumber(item.number)}
              ranges={match.numberRanges}
            />
          ) : (
            formatBotItemNumber(item.number)
          )}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5 tabular-nums">
          {unseen ? <span aria-hidden className="size-1.5 rounded-full bg-foreground" /> : null}
          {snoozed && item.snoozedUntil !== null
            ? t('bots.items.snooze.rowUntil', 'until {{when}}', {
                when: formatBotItemSnoozeTime(item.snoozedUntil, now)
              })
            : formatUiShortTimeAgo(botItemActivityAt(item, now), intlLocale, now)}
        </span>
      </div>
      <BotRowHoverCard
        side="right"
        card={
          details
            ? ({ close }) => (
                <BotItemHoverCard
                  bot={bot}
                  item={item}
                  question={question}
                  waitingCard={waitingCard}
                  wait={wait}
                  onOpen={() => actions.onOpen(item)}
                  onClose={close}
                />
              )
            : null
        }
      >
        {/* Its ::after covers the card, so the whole card opens the item. */}
        <button
          type="button"
          data-bot-board-open=""
          aria-current={open ? 'true' : undefined}
          className="cursor-pointer text-left outline-none after:absolute after:inset-0 after:content-['']"
          onClick={() => actions.onOpen(item)}
        >
          <span
            className={cn(
              'line-clamp-2 break-words text-[13px] leading-[18px]',
              closed || quiet ? 'text-muted-foreground' : 'text-foreground'
            )}
          >
            {match && match.titleRanges.length > 0 ? (
              <BotSearchMarkedText text={item.title} ranges={match.titleRanges} />
            ) : (
              item.title
            )}
          </span>
          {snippet ? (
            <span className="mt-1 line-clamp-2 break-words text-xs text-muted-foreground">
              {snippet}
            </span>
          ) : null}
        </button>
      </BotRowHoverCard>
    </div>
  )
})

function StatusMenu({
  item,
  quiet,
  waiting,
  actions
}: {
  item: BotItem
  quiet: boolean
  /** The item's host has Waiting. */
  waiting: boolean
  actions: BotBoardCardActions
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          // Above the card's own button; its icon lines up with the title's left edge.
          className="relative z-10 -my-1 -ml-1.5 shrink-0"
          aria-label={t('bots.board.changeStatus', 'Change status of {{title}}, now {{status}}', {
            title: item.title,
            status: botItemStatusName(item.status, t)
          })}
        >
          <BotItemStatusIcon status={item.status} stale={quiet} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {botItemPickerStatuses(waiting).map((status) => (
          <DropdownMenuItem
            key={status}
            // Waiting again edits what it waits on.
            disabled={status === item.status && status !== 'waiting'}
            onSelect={() => actions.onStatus(item, status)}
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
            <BotItemSnoozeMenuItems items={[item]} snoozing={actions.snoozing} />
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
