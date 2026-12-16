// Quiet unified status row for the agent's own item creation or status moves inside an update fold.
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { BotItemStatusIcon } from '@/components/bots/items/BotItemStatusIcon'
import { botItemStatusName } from '@/components/bots/items/bot-item-status-name'
import { openBotItemInHome } from '@/components/bots/items/bot-item-open'
import {
  botItemNoteStatusItems,
  type BotItemNoteView
} from '../../../../../shared/bots/bot-item-note'
import { useNativeChatVisualOwner } from '../media/visuals/native-chat-visual-owner'
import {
  NATIVE_CHAT_TIMELINE_ICON_SLOT_CLASS,
  NATIVE_CHAT_TIMELINE_ROW_CLASS,
  NATIVE_CHAT_TIMELINE_ROW_INTERACTIVE_CLASS,
  NativeChatTimelineRightSlot
} from '../messages/events/native-chat-timeline-row'

export function NativeChatBotItemStatusRow({ note }: { note: BotItemNoteView }): React.JSX.Element {
  const t = useTranslate()
  const chat = useNativeChatVisualOwner()
  const items = botItemNoteStatusItems(note)
  return (
    <div className="@container/item-status flex flex-col gap-0.5 text-sm">
      {items.map((item) => {
        const status = botItemStatusName(item.status, t)
        return (
          <button
            key={item.uid}
            type="button"
            data-bot-item-status-row=""
            aria-label={t('bots.items.chat.chipLabel', '{{title}}, {{status}}', {
              title: item.title,
              status
            })}
            className={cn(
              NATIVE_CHAT_TIMELINE_ROW_CLASS,
              NATIVE_CHAT_TIMELINE_ROW_INTERACTIVE_CLASS,
              'grid grid-cols-[auto_minmax(0,1fr)_auto] gap-y-0.5 py-1 @max-[10em]/item-status:gap-x-1 @[18em]/item-status:flex @[18em]/item-status:py-0',
              'cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
            )}
            onClick={() =>
              chat
                ? openBotItemInHome(item.uid, note.owner?.botId, chat)
                : openBotItemInHome(item.uid, note.owner?.botId)
            }
          >
            <span aria-hidden className={NATIVE_CHAT_TIMELINE_ICON_SLOT_CLASS}>
              <BotItemStatusIcon status={item.status} />
            </span>
            <span className="contents min-w-0 grow basis-0 items-center gap-1.5 @[18em]/item-status:flex">
              <span
                className="order-last col-span-full min-w-0 font-medium text-chat-foreground @max-[18em]/item-status:line-clamp-2 @max-[18em]/item-status:leading-5 @max-[18em]/item-status:[overflow-wrap:anywhere] @[18em]/item-status:order-none @[18em]/item-status:truncate"
                title={item.title}
              >
                {item.title}
              </span>
              <span aria-hidden className="shrink-0 @max-[18em]/item-status:hidden">
                ·
              </span>
              <span className="max-w-full shrink-0 text-xs text-chat-foreground-faint [overflow-wrap:anywhere] @[18em]/item-status:max-w-1/2">
                {status}
              </span>
            </span>
            <NativeChatTimelineRightSlot kind="open" revealOnHover />
          </button>
        )
      })}
    </div>
  )
}
