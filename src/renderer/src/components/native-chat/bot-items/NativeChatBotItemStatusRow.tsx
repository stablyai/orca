// Quiet unified status row for the agent's own item creation or status moves inside an update fold.
// The recorded status is the event's own; a live read that has since moved the item on adds its
// current status beside it ("Waiting → Now: Done"), so an old row never reads as still current.
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BotRef } from '@/lib/bot-hosts'
import { useBotForChat, useBotGroupForWorkspace } from '@/components/bots/bot-workspace'
import { BotItemStatusIcon } from '@/components/bots/items/BotItemStatusIcon'
import { botItemStatusName } from '@/components/bots/items/bot-item-status-name'
import { openBotItemInHome } from '@/components/bots/items/bot-item-open'
import {
  botItemNoteStatusItems,
  type BotItemNoteItem,
  type BotItemNoteView
} from '../../../../../shared/bots/bot-item-note'
import { useNativeChatVisualOwner } from '../media/visuals/native-chat-visual-owner'
import {
  NATIVE_CHAT_TIMELINE_ICON_SLOT_CLASS,
  NATIVE_CHAT_TIMELINE_ROW_CLASS,
  NATIVE_CHAT_TIMELINE_ROW_INTERACTIVE_CLASS,
  NativeChatTimelineRightSlot
} from '../messages/events/native-chat-timeline-row'
import { botItemNowStatus, useBotItemLiveRead } from './bot-item-live-read'

function StatusItemRow({
  item,
  itemBot,
  ownerBotId
}: {
  item: BotItemNoteItem
  itemBot: BotRef | null
  ownerBotId?: string
}): React.JSX.Element {
  const t = useTranslate()
  const now = botItemNowStatus(item.status, useBotItemLiveRead(itemBot, item.uid))
  const recorded = botItemStatusName(item.status, t)
  return (
    <button
      type="button"
      data-bot-item-status-row=""
      aria-label={
        now
          ? t('bots.items.chat.chipThenNowLabel', '{{title}}, then {{status}}; now {{now}}', {
              title: item.title,
              status: recorded,
              now: botItemStatusName(now, t)
            })
          : t('bots.items.chat.chipLabel', '{{title}}, {{status}}', {
              title: item.title,
              status: recorded
            })
      }
      className={cn(
        NATIVE_CHAT_TIMELINE_ROW_CLASS,
        NATIVE_CHAT_TIMELINE_ROW_INTERACTIVE_CLASS,
        'cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
      )}
      onClick={() => openBotItemInHome(item.uid, ownerBotId)}
    >
      <span aria-hidden className={NATIVE_CHAT_TIMELINE_ICON_SLOT_CLASS}>
        <BotItemStatusIcon status={now ?? item.status} />
      </span>
      <span className="flex min-w-0 grow basis-0 items-center gap-1.5">
        <span className="min-w-0 truncate font-medium text-chat-foreground" title={item.title}>
          {item.title}
        </span>
        <span aria-hidden className="shrink-0">
          ·
        </span>
        <span className="shrink-0 whitespace-nowrap text-xs text-chat-foreground-faint">
          {recorded}
        </span>
        {now ? (
          <>
            <span aria-hidden className="shrink-0 text-xs text-chat-foreground-faint">
              →
            </span>
            <span className="shrink-0 whitespace-nowrap text-xs text-chat-foreground">
              {t('bots.items.chat.nowStatus', 'Now: {{status}}', {
                status: botItemStatusName(now, t)
              })}
            </span>
          </>
        ) : null}
      </span>
      <NativeChatTimelineRightSlot kind="open" revealOnHover />
    </button>
  )
}

export function NativeChatBotItemStatusRow({ note }: { note: BotItemNoteView }): React.JSX.Element {
  const owner = useNativeChatVisualOwner()
  const bot = useBotForChat(owner)
  const group = useBotGroupForWorkspace(bot ? null : (owner?.worktreeId ?? null))
  const home = bot ?? group
  // The bot that owns the items: the note's owner, else this bot's own chat's (a group owns none).
  const itemBot = home && note.owner?.botId ? { hostId: home.hostId, id: note.owner.botId } : bot
  return (
    <div className="flex flex-col gap-0.5">
      {botItemNoteStatusItems(note).map((item) => (
        <StatusItemRow
          key={item.uid}
          item={item}
          itemBot={itemBot}
          ownerBotId={note.owner?.botId}
        />
      ))}
    </div>
  )
}
