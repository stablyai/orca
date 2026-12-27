// The strip naming a card's items: at the card's top, and held at the transcript's top while a long
// card scrolls under it.
import { ArrowUpRight } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useBotForChat } from '@/lib/bots/workspaces/bot-workspace'
import { BotItemStatusIcon } from '@/components/bots/items/status/BotItemStatusIcon'
import { botItemStatusName } from '@/components/bots/items/status/bot-item-status-name'
import { openBotItemInHome } from '@/components/bots/items/opening/bot-item-open'
import type { NativeChatBotTurnItem } from '#shared/native-chat/transcript/bot-chat/native-chat-bot-turn-items'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { useBotItemLiveRead } from './bot-item-live-read'

export const ITEM_CARD_HEADER_BUTTON_CLASS =
  'group/item flex min-h-8 min-w-0 items-center gap-2 px-3 text-left text-sm hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'

/** The item as its page has it now, else as the chat last recorded it. */
export function useShownNativeChatItem(item: NativeChatBotTurnItem): Pick<
  NativeChatBotTurnItem,
  'status'
> & {
  title: string
  uid: string
} {
  const chatBot = useBotForChat(useNativeChatVisualOwner())
  const owner =
    chatBot && item.ownerBotId ? { hostId: chatBot.hostId, id: item.ownerBotId } : chatBot
  const found = useBotItemLiveRead(owner, item.uid)
  // An item only a link named is read by its number first; its changes arrive under its uid.
  const uid = found?.uid ?? item.uid
  const live = useBotItemLiveRead(owner, uid) ?? found
  return {
    uid,
    title: live?.title ?? item.title ?? `#${item.number}`,
    status: live?.status ?? item.status
  }
}

/** An item by its status and title. */
export function NativeChatItemLabel({
  title,
  status,
  namesStatus = true
}: {
  title: string
  status: NativeChatBotTurnItem['status']
  namesStatus?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <span aria-hidden className="flex size-4 shrink-0 items-center justify-center">
        {status ? <BotItemStatusIcon status={status} /> : null}
      </span>
      <span className="min-w-0 truncate font-medium text-chat-foreground-strong" title={title}>
        {title}
      </span>
      {status && namesStatus ? (
        <span className="shrink-0 whitespace-nowrap text-xs text-chat-foreground-faint">
          {botItemStatusName(status, t)}
        </span>
      ) : null}
    </>
  )
}

export function NativeChatBotItemName({
  item,
  namesStatus = true
}: {
  item: NativeChatBotTurnItem
  /** False where only the icon says it. */
  namesStatus?: boolean
}): React.JSX.Element {
  const { title, status } = useShownNativeChatItem(item)
  return <NativeChatItemLabel title={title} status={status} namesStatus={namesStatus} />
}

function HeaderItem({ item }: { item: NativeChatBotTurnItem }): React.JSX.Element {
  const { uid } = useShownNativeChatItem(item)
  return (
    <button
      type="button"
      data-bot-item-card-open={item.number}
      className={cn(ITEM_CARD_HEADER_BUTTON_CLASS, 'flex-1')}
      onClick={() => openBotItemInHome(uid, item.ownerBotId)}
    >
      <NativeChatBotItemName item={item} />
      <ArrowUpRight
        aria-hidden
        className="ms-auto size-3.5 shrink-0 text-chat-foreground-faint group-hover/item:text-chat-foreground"
      />
    </button>
  )
}

/** Two items share the header; past two, the first keeps it and the rest open from a menu. */
export function NativeChatBotItemCardHeader({
  items
}: {
  items: readonly NativeChatBotTurnItem[]
}): React.JSX.Element {
  const t = useTranslate()
  const shown = items.length > 2 ? items.slice(0, 1) : items
  const rest = items.slice(shown.length)
  return (
    <div className="flex divide-x divide-chat-code-border overflow-hidden rounded-t-lg border-b border-chat-code-border bg-chat-code-surface">
      {shown.map((item) => (
        <HeaderItem key={item.uid} item={item} />
      ))}
      {rest.length > 0 ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-bot-item-card-more
              className={cn(ITEM_CARD_HEADER_BUTTON_CLASS, 'shrink-0 text-chat-foreground-faint')}
            >
              {t('components.native-chat.itemCard.more', '{{count}} more', { count: rest.length })}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-w-80">
            {rest.map((item) => (
              <DropdownMenuItem
                key={item.uid}
                onSelect={() => openBotItemInHome(item.uid, item.ownerBotId)}
              >
                <NativeChatBotItemName item={item} />
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  )
}
