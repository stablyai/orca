import { Reply } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { BotGroupRoomRow } from '#shared/bots/groups/bot-group-room-order'

/** The first words of the post an answer serves; a click goes there. */
export function BotGroupQuestionLink({
  question,
  onOpen
}: {
  question: NonNullable<BotGroupRoomRow['question']>
  onOpen: (messageId: string, focus: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('components.native-chat.reply.showOriginal', 'Show the original message')
  return (
    <button
      type="button"
      title={question.text}
      aria-label={`${label}: ${question.text}`}
      onClick={(event) => onOpen(question.id, event.detail === 0)}
      className="flex max-w-full min-w-0 items-center gap-1 rounded-sm text-xs text-chat-foreground-faint hover:text-chat-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Reply aria-hidden className="size-3 shrink-0" />
      <span className="truncate">{question.text}</span>
    </button>
  )
}
