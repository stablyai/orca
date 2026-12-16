import { useState } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { BotItemStatusIcon } from '@/components/bots/items/BotItemStatusIcon'
import { botItemStatusName } from '@/components/bots/items/bot-item-status-name'
import { openBotItemInHome } from '@/components/bots/items/bot-item-open'
import { useBotForChat } from '@/components/bots/bot-workspace'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { BotItemNoteItem } from '../../../../../shared/bots/bot-item-note'
import { NATIVE_CHAT_INLINE_CHIP } from '../messages/events/native-chat-inline-chip'
import { useNativeChatVisualOwner } from '../media/visuals/native-chat-visual-owner'
import { useBotItemChipPreview } from './bot-item-live-read'

function ChipPreview({
  item,
  ownerBotId
}: {
  item: BotItemNoteItem
  ownerBotId?: string
}): React.JSX.Element {
  const t = useTranslate()
  const chat = useNativeChatVisualOwner()
  const bot = useBotForChat(chat, useAppStoreKey('activeWorktreeId'))
  const hostId = chat ? getRuntimeTargetHostId(chat.target) : bot?.hostId
  const live = useBotItemChipPreview(
    hostId && ownerBotId ? { hostId, id: ownerBotId } : bot,
    item.uid
  )
  return (
    <span className="flex max-w-sm flex-col gap-0.5 [overflow-wrap:anywhere]">
      <span className="font-medium">{live?.title ?? item.title}</span>
      <span>{botItemStatusName(live?.status ?? item.status, t)}</span>
    </span>
  )
}

export function ItemChip({
  item,
  className,
  wrap,
  ownerBotId
}: {
  item: BotItemNoteItem
  className?: string
  wrap?: boolean
  ownerBotId?: string
}): React.JSX.Element {
  const t = useTranslate()
  const chat = useNativeChatVisualOwner()
  // The preview, and its live read, exist only while the tooltip is open.
  const [open, setOpen] = useState(false)
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <button
          type="button"
          // The glyph alone shows the status, so the chip says it.
          aria-label={t('bots.items.chat.chipLabel', '{{title}}, {{status}}', {
            title: item.title,
            status: botItemStatusName(item.status, t)
          })}
          className={cn(NATIVE_CHAT_INLINE_CHIP, className)}
          onClick={() => openBotItemInHome(item.uid, ownerBotId, chat)}
        >
          <BotItemStatusIcon status={item.status} />
          <span className={wrap ? 'text-left [overflow-wrap:anywhere]' : 'min-w-0 truncate'}>
            {item.title}
          </span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4} className="max-w-[calc(100vw-1rem)]">
        {open ? <ChipPreview item={item} ownerBotId={ownerBotId} /> : null}
      </TooltipContent>
    </Tooltip>
  )
}

export function ItemChipList({
  items,
  ownerBotId,
  detail
}: {
  items: readonly BotItemNoteItem[]
  ownerBotId?: string
  detail?: string
}): React.JSX.Element {
  return (
    <div className="flex flex-col items-start gap-1">
      {items.map((item) => (
        <ItemChip key={item.uid} item={item} ownerBotId={ownerBotId} wrap className="max-w-full" />
      ))}
      {detail ? (
        <p className="text-sm text-chat-foreground [overflow-wrap:anywhere]">{detail}</p>
      ) : null}
    </div>
  )
}
