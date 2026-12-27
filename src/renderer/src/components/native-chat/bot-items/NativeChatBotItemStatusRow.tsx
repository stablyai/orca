// Quiet unified status row for the agent's own item creation or status moves inside an update fold.
import { useContext } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { BotItemStatusIcon } from '@/components/bots/items/status/BotItemStatusIcon'
import { botItemStatusName } from '@/components/bots/items/status/bot-item-status-name'
import { openBotItemInHome } from '@/components/bots/items/opening/bot-item-open'
import { botItemNoteStatusItems, type BotItemNoteView } from '#shared/bots/items/bot-item-note'
import { NativeChatCardItemContext } from './native-chat-card-item-context'
import {
  NATIVE_CHAT_TIMELINE_ICON_SLOT_CLASS,
  NATIVE_CHAT_TIMELINE_ROW_CLASS,
  NATIVE_CHAT_TIMELINE_ROW_INTERACTIVE_CLASS,
  NativeChatTimelineRightSlot
} from '../messages/events/native-chat-timeline-row'

export function NativeChatBotItemStatusRow({ note }: { note: BotItemNoteView }): React.JSX.Element {
  const t = useTranslate()
  const items = botItemNoteStatusItems(note)
  const cardItem = useContext(NativeChatCardItemContext)
  return (
    <div className="flex flex-col gap-0.5">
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
              'cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
            )}
            onClick={() => openBotItemInHome(item.uid, note.owner?.botId)}
          >
            <span aria-hidden className={NATIVE_CHAT_TIMELINE_ICON_SLOT_CLASS}>
              <BotItemStatusIcon status={item.status} />
            </span>
            <span className="flex min-w-0 grow basis-0 items-center gap-1.5">
              {item.uid === cardItem ? (
                <span className="min-w-0 truncate text-xs text-chat-foreground-faint">
                  {note.entries.some(({ uid, event }) => uid === item.uid && event === 'made')
                    ? t('components.native-chat.itemCard.created', 'Created · {{status}}', {
                        status
                      })
                    : t('components.native-chat.itemCard.movedTo', 'Moved to {{status}}', {
                        status
                      })}
                </span>
              ) : (
                <>
                  <span
                    className="min-w-0 truncate font-medium text-chat-foreground"
                    title={item.title}
                  >
                    {item.title}
                  </span>
                  <span aria-hidden className="shrink-0">
                    ·
                  </span>
                  <span className="shrink-0 whitespace-nowrap text-xs text-chat-foreground-faint">
                    {status}
                  </span>
                </>
              )}
            </span>
            <NativeChatTimelineRightSlot kind="open" revealOnHover />
          </button>
        )
      })}
    </div>
  )
}
