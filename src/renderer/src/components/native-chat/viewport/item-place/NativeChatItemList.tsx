// The item switcher's list: each chat's items as the bot's Items tab groups them, this chat's first.
import { useState, type ReactNode } from 'react'
import { ArrowUpRight, ChevronDown, ChevronRight } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { openBotSession } from '@/components/bots/chats/bot-session-open'
import { useBotPanelFold, type BotPanelFoldId } from '@/lib/bots/panel/use-bot-panel-fold'
import { BotItemNumberColumn } from '@/components/bots/items/list/BotItemNumberColumn'
import { BotItemStatusIcon } from '@/components/bots/items/status/BotItemStatusIcon'
import { formatBotItemSnoozeTime } from '@/components/bots/items/status/bot-item-snooze-time'
import { openBotItemInHome } from '@/components/bots/items/opening/bot-item-open'
import type { Bot } from '#shared/bot-types'
import {
  BOT_ITEM_GROUP_ROWS,
  BOT_ITEM_GROUPS_FOLDED_BY_DEFAULT,
  type BotItemGroupId
} from '#shared/bots/bot-item-groups'
import { botItemGroupName } from '#shared/bots/items/bot-item-status-name'
import { botItemActivityAt, formatBotItemNumber } from '#shared/bots/items/bot-items'
import { shownRowCount } from '#shared/list-overflow'
import type { NativeChatBotTurnItem } from '#shared/native-chat/transcript/bot-chat/native-chat-bot-turn-items'
import { useShownNativeChatItem } from '../../bot-items/NativeChatBotItemCardHeader'
import {
  openNativeChatItemCount,
  type NativeChatBotChatItems,
  type NativeChatItemGroup,
  type NativeChatItemRow
} from './native-chat-bot-chat-items'
import { requestNativeChatItemPlace } from './native-chat-item-place-request'
import type { NativeChatItemPlace } from './use-native-chat-item-place'

type RowName = Pick<NativeChatBotTurnItem, 'number' | 'status'> & { title: string }

/** The row as the Items tab words it: status icon, number, title. */
function ItemName({
  name: { number, title, status },
  groupId
}: {
  name: RowName
  groupId: BotItemGroupId
}): React.JSX.Element {
  return (
    <>
      <span aria-hidden className="flex w-4 shrink-0 items-center justify-center">
        {status ? (
          <BotItemStatusIcon status={status} stale={groupId === 'stale' || groupId === 'snoozed'} />
        ) : null}
      </span>
      <span className="flex min-w-0 flex-1 items-baseline">
        <BotItemNumberColumn number={number} />
        <span
          title={title}
          className={cn(
            'min-w-0 truncate',
            groupId === 'closed' ? 'text-muted-foreground' : 'text-foreground'
          )}
        >
          {title}
        </span>
      </span>
    </>
  )
}

function MentionedItemName({
  item,
  groupId
}: {
  item: NativeChatBotTurnItem
  groupId: BotItemGroupId
}): React.JSX.Element {
  const { title, status } = useShownNativeChatItem(item)
  return <ItemName name={{ number: item.number, title, status }} groupId={groupId} />
}

function RowEnd({
  row: { item, mention, unseen },
  groupId,
  here,
  now
}: {
  row: NativeChatItemRow
  groupId: BotItemGroupId
  here: boolean
  now: number
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const places = mention?.runCount ?? 0
  const snoozedUntil = groupId === 'snoozed' ? item?.snoozedUntil : null
  return (
    <span className="flex shrink-0 items-center gap-2 text-xs tabular-nums whitespace-nowrap text-muted-foreground">
      {here && places > 1 ? (
        <span>
          {t('components.native-chat.itemPlace.runs', '{{count}} places', { count: places })}
        </span>
      ) : null}
      {here && places === 0 ? (
        <span>{t('components.native-chat.itemPlace.unsaid', 'No messages yet')}</span>
      ) : null}
      {unseen ? <span aria-hidden className="size-1.5 rounded-full bg-foreground" /> : null}
      {item ? (
        <span data-native-chat-item-age="">
          {snoozedUntil
            ? t('bots.items.snooze.rowUntil', 'until {{when}}', {
                when: formatBotItemSnoozeTime(snoozedUntil, now)
              })
            : formatUiShortTimeAgo(botItemActivityAt(item, now), intlLocale, now)}
        </span>
      ) : null}
    </span>
  )
}

/** A fold as the Items tab has it: the stored flag flips how the group starts. */
function useListFold(
  bot: Bot | null,
  id: BotPanelFoldId,
  startsOpen: boolean
): { open: boolean; toggle: () => void } {
  const { open: unflipped, onOpenChange } = useBotPanelFold(bot?.id ?? '', id)
  return { open: unflipped === startsOpen, toggle: () => onOpenChange(!unflipped) }
}

type ListContext = {
  bot: Bot | null
  current: readonly NativeChatBotTurnItem[]
  now: number
  /** Goes to where a chat is about the row's item, or opens the item. */
  onPick: (row: NativeChatItemRow) => void
}

const openRow = ({ item, mention }: NativeChatItemRow): void => {
  if (item) {
    openBotItemInHome(item.uid, item.owner.botId)
  } else if (mention) {
    openBotItemInHome(mention.item.uid, mention.item.ownerBotId)
  }
}

function StatusGroup({
  group: { id, rows },
  here,
  list
}: {
  group: NativeChatItemGroup
  /** This chat's: its rows say where the transcript is about them. */
  here: boolean
  list: ListContext
}): React.JSX.Element {
  const t = useTranslate()
  const { open, toggle } = useListFold(
    list.bot,
    `chat-items-${id}`,
    !BOT_ITEM_GROUPS_FOLDED_BY_DEFAULT.has(id)
  )
  const isCurrent = ({ mention }: NativeChatItemRow): boolean =>
    here && mention !== null && list.current.some(({ uid }) => uid === mention.item.uid)
  const currentAt = rows.findIndex(isCurrent)
  const [showsAll, setShowsAll] = useState(false)
  const shown = showsAll
    ? rows.length
    : shownRowCount(rows.length, Math.max(BOT_ITEM_GROUP_ROWS, currentAt + 1))
  const name = botItemGroupName(id, t)
  const holdsCurrent = !open && currentAt !== -1
  return (
    <div role="group" aria-label={name} data-native-chat-item-group={id}>
      <div
        data-current={holdsCurrent ? '' : undefined}
        className="rounded-md data-current:bg-accent"
      >
        <DropdownMenuItem
          aria-expanded={open}
          aria-current={holdsCurrent ? 'location' : undefined}
          className="h-7"
          onSelect={(event) => {
            event.preventDefault()
            toggle()
          }}
        >
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <span className="font-semibold text-muted-foreground/80">{name}</span>
            {open ? null : <span className="tabular-nums">{rows.length}</span>}
            <ChevronDown
              aria-hidden
              className={cn(
                'ms-1 size-3 text-muted-foreground/80 transition-[rotate,opacity] motion-reduce:transition-none',
                open ? 'opacity-0 in-[[data-highlighted]]:opacity-100' : '-rotate-90'
              )}
            />
          </span>
        </DropdownMenuItem>
      </div>
      {open
        ? rows.slice(0, shown).map((row) => (
            <div
              key={row.key}
              data-current={isCurrent(row) ? '' : undefined}
              className="flex items-center rounded-md has-focus:bg-accent/60 data-current:bg-accent"
            >
              <DropdownMenuItem
                className="min-w-0 flex-1"
                aria-current={isCurrent(row) ? 'location' : undefined}
                onSelect={() => list.onPick(row)}
              >
                {row.item ? (
                  <ItemName name={row.item} groupId={id} />
                ) : row.mention ? (
                  <MentionedItemName item={row.mention.item} groupId={id} />
                ) : null}
                <RowEnd row={row} groupId={id} here={here} now={list.now} />
              </DropdownMenuItem>
              <DropdownMenuItem
                variant="account-row-action"
                className="shrink-0"
                aria-label={t('components.native-chat.itemPlace.open', 'Open in the sidebar')}
                onSelect={() => openRow(row)}
              >
                <ArrowUpRight className="size-3.5 text-chat-foreground-faint" />
              </DropdownMenuItem>
            </div>
          ))
        : null}
      {open && shown < rows.length ? (
        <DropdownMenuItem
          onSelect={(event) => {
            event.preventDefault()
            setShowsAll(true)
          }}
        >
          <span className="ms-6 text-xs text-muted-foreground">
            {t('bots.items.group.showMore', 'Show {{count}} more', { count: rows.length - shown })}
          </span>
        </DropdownMenuItem>
      ) : null}
    </div>
  )
}

function ChatSection({
  bot,
  fold,
  startsOpen,
  name,
  groups,
  children
}: {
  bot: Bot
  fold: BotPanelFoldId
  startsOpen: boolean
  name: string
  groups: readonly NativeChatItemGroup[]
  children: ReactNode
}): React.JSX.Element {
  const { open, toggle } = useListFold(bot, fold, startsOpen)
  return (
    <div role="group" aria-label={name} data-native-chat-item-chat={open ? 'open' : 'folded'}>
      <div className="sticky -top-1 z-1 rounded-md bg-popover">
        <DropdownMenuItem
          aria-expanded={open}
          onSelect={(event) => {
            event.preventDefault()
            toggle()
          }}
        >
          <ChevronRight
            aria-hidden
            className={cn(
              'size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none',
              open && 'rotate-90'
            )}
          />
          <span className="min-w-0 truncate font-medium text-foreground" title={name}>
            {name}
          </span>
          {open ? null : (
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
              {openNativeChatItemCount(groups)}
            </span>
          )}
          {!open && groups.some(({ id }) => id === 'needs_you') ? (
            <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-agent-question" />
          ) : null}
        </DropdownMenuItem>
      </div>
      {open ? children : null}
    </div>
  )
}

export function NativeChatItemList({
  bot,
  sessionId,
  items: { own, others },
  current,
  now,
  retry,
  goTo
}: {
  bot: Bot | null
  sessionId: string | null
  items: NativeChatBotChatItems
  current: readonly NativeChatBotTurnItem[]
  now: number
  retry: (() => void) | null
  goTo: NativeChatItemPlace['goTo'] | undefined
}): React.JSX.Element {
  const t = useTranslate()
  const shared = { bot, current, now }
  const here: ListContext = {
    ...shared,
    onPick: (row) => (row.mention ? goTo?.(row.mention.run) : openRow(row))
  }
  const inChat = (bot: Bot, chatId: string): ListContext => ({
    ...shared,
    onPick: ({ item }) => {
      if (item) {
        openBotSession(bot, chatId)
        requestNativeChatItemPlace({ sessionId: chatId, uid: item.uid, number: item.number })
      }
    }
  })
  const ownGroups = own.map((group) => (
    <StatusGroup key={group.id} group={group} here list={here} />
  ))
  // As wide as the widest number, so every title starts in one column.
  const numbers = [own, ...others.map(({ groups }) => groups)].flatMap((groups) =>
    groups.flatMap(({ rows }) =>
      rows.map(({ item, mention }) => (item ?? mention?.item)?.number ?? 0)
    )
  )
  const numberColumn: React.CSSProperties & { '--bot-item-number-chars': number } = {
    '--bot-item-number-chars': formatBotItemNumber(Math.max(0, ...numbers)).length
  }
  return (
    <div style={numberColumn}>
      {bot && others.length > 0 && own.length > 0 ? (
        <ChatSection
          bot={bot}
          fold={`chat-items-own:${sessionId}`}
          startsOpen
          name={t('components.native-chat.itemPlace.thisChat', 'This chat')}
          groups={own}
        >
          {ownGroups}
        </ChatSection>
      ) : (
        ownGroups
      )}
      {bot && others.length > 0 ? (
        <div className={cn(own.length > 0 && 'mt-1 border-t border-border/60 pt-1')}>
          {others.map(({ chatId, chat, groups }) => (
            <ChatSection
              key={chatId}
              bot={bot}
              fold={`chat-items-other:${chatId}`}
              startsOpen={false}
              name={
                chat.kind === 'home'
                  ? t('bots.items.homeChat', 'Home Chat')
                  : (chat.title ?? t('bots.items.chatFallback', 'Chat'))
              }
              groups={groups}
            >
              {groups.map((group) => (
                <StatusGroup key={group.id} group={group} here={false} list={inChat(bot, chatId)} />
              ))}
            </ChatSection>
          ))}
        </div>
      ) : null}
      {retry ? (
        <DropdownMenuItem
          onSelect={(event) => {
            event.preventDefault()
            retry()
          }}
        >
          <span className="text-xs text-muted-foreground">
            {t(
              'components.native-chat.itemPlace.unread',
              'Couldn’t read the other chats’ items. Retry'
            )}
          </span>
        </DropdownMenuItem>
      ) : null}
    </div>
  )
}
