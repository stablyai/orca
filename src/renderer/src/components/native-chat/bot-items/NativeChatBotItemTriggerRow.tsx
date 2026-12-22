// The line above a turn an item change started: who or what woke the bot, opening the item.
import type { RefObject } from 'react'
import { ListTodo } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { openBotItemInHome } from '@/components/bots/items/bot-item-open'
import { useBotForChat } from '@/components/bots/bot-workspace'
import {
  botItemTriggerCopy,
  type BotItemMailTrigger
} from '../../../../../shared/bots/bot-item-mail-trigger'
import { botItemMailOwner } from '../../../../../shared/bots/bot-item-owner'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { useNativeChatVisualOwner } from '../media/visuals/native-chat-visual-owner'
import {
  NATIVE_CHAT_TIMELINE_ICON_SLOT_CLASS,
  NATIVE_CHAT_TIMELINE_ROW_CLASS,
  NATIVE_CHAT_TIMELINE_ROW_INTERACTIVE_CLASS,
  NativeChatTimelineRightSlot
} from '../messages/events/native-chat-timeline-row'

export function NativeChatBotItemTriggerRow({
  message,
  trigger,
  rowRef
}: {
  message: NativeChatMessage
  trigger: BotItemMailTrigger
  rowRef: RefObject<HTMLDivElement | null>
}): React.JSX.Element {
  const t = useTranslate()
  const bot = useBotForChat(useNativeChatVisualOwner(), useAppStoreKey('activeWorktreeId'))
  const { line, title, label } = botItemTriggerCopy(trigger, t, bot)
  const item = trigger.items[0]
  const words = (
    <>
      <span aria-hidden className={NATIVE_CHAT_TIMELINE_ICON_SLOT_CLASS}>
        <ListTodo className="size-3.5" />
      </span>
      <span className="flex min-w-0 grow basis-0 items-center gap-1.5">
        {/* Wraps before it would cut the item's number; the title gives way first. */}
        <span className="max-w-full shrink-0 text-chat-foreground">{line}</span>
        {title ? (
          <span className="min-w-0 truncate" title={title}>
            · {title}
          </span>
        ) : null}
      </span>
    </>
  )
  return (
    <div ref={rowRef} data-native-chat-message-id={message.id}>
      {item ? (
        <button
          type="button"
          data-bot-item-trigger-row=""
          aria-label={label}
          className={cn(
            NATIVE_CHAT_TIMELINE_ROW_CLASS,
            NATIVE_CHAT_TIMELINE_ROW_INTERACTIVE_CLASS,
            'cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
          )}
          onClick={() => openBotItemInHome(item.uid, botItemMailOwner(message.from)?.botId)}
        >
          {words}
          <NativeChatTimelineRightSlot kind="open" className="hidden can-hover:flex" />
        </button>
      ) : (
        <div className={NATIVE_CHAT_TIMELINE_ROW_CLASS} data-bot-item-trigger-row="">
          {words}
        </div>
      )}
    </div>
  )
}
