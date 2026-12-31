import { useContext } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import {
  editedQuestion,
  questionPostId,
  type BotGroupQuestion
} from '#shared/bots/groups/bot-group-room-order'
import { nativeChatImageLabelCopy } from '@/components/native-chat/media/images/native-chat-image-label'
import { BotAvatar } from '../avatars/BotAvatar'
import { OwnerAvatar } from '../avatars/OwnerAvatar'
import { BotGroupMarksContext } from './use-bot-group-marks'

const FACE = 'size-4 shrink-0 rounded-full text-3xs'

/** What a late answer replies to, tied to the picture of the member below; a click goes there. */
export function BotGroupQuotedQuestion({
  question,
  onOpen
}: {
  question: BotGroupQuestion
  onOpen: (messageId: string, focus: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const bots = useBots()
  const postId = questionPostId(question)
  const edit = useContext(BotGroupMarksContext)?.byPost.get(postId)?.edit?.text
  const { text: quote, from, imageCount } = editedQuestion(question, edit)
  const text = imageCount ? nativeChatImageLabelCopy(t).imageCount(imageCount) : quote
  const name = from?.name ?? t('bots.items.activity.you', 'You')
  const label = t(
    'bots.items.activity.replyingTo',
    'Replying to: {{question}}. Go to the question',
    {
      question: `${name}: ${text}`
    }
  )
  return (
    <div className="@container/turn mb-1">
      <div className="relative pl-8 @max-[18em]/turn:pl-6">
        <span
          aria-hidden
          className="absolute top-2 -bottom-0.5 left-3 w-4 rounded-tl-md border-t border-l border-chat-foreground-faint/50 @max-[18em]/turn:left-2.5 @max-[18em]/turn:w-2.5"
        />
        <button
          type="button"
          title={text}
          aria-label={label}
          onClick={(event) => onOpen(postId, event.detail === 0)}
          className="flex h-4 max-w-full min-w-0 items-center gap-1.5 rounded-sm text-xs text-chat-foreground-faint hover:text-chat-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {from ? (
            <BotAvatar
              bot={
                bots.find((bot) => bot.id === from.id) ?? { ...from, avatar: null, hostId: 'local' }
              }
              className={FACE}
            />
          ) : (
            <OwnerAvatar className={FACE} />
          )}
          <span className="max-w-1/2 shrink-0 truncate font-medium">{name}</span>
          <span dir="auto" className="truncate">
            {text}
          </span>
        </button>
      </div>
    </div>
  )
}
