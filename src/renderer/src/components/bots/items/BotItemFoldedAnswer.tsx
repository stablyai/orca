// A line’s answer on the waiting ask’s card and what a
// held answer carries besides its words: its images as the comment box's thumbnails, numbered as in
// the box, and its files as the comment card's file links.
import { useContext } from 'react'
import { Check, Minus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { basename } from '@/lib/path'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { botItemQuestionLine } from '../../../../../shared/bots/bot-item-ask'
import {
  botItemHeldAnswerShown,
  type BotItemHeldAnswer
} from '../../../../../shared/bots/bot-item-held-answers'
import { stripImagePromptMarker } from '../../../../../shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { NativeChatImageAttachmentPreview } from '../../native-chat/attachments/chips/NativeChatImageAttachmentPreview'
import { NativeChatMarkdownImageOwnerContext } from '../../native-chat/media/images/native-chat-markdown-image-owner'
import { BotItemCommentFiles } from './BotItemCommentFiles'

/** A line's answer as its folded line shows it: a held one's words, with what rides along beside them;
 *  an answer given or on its way, as its words. */
export function botItemShownAnswer(answer: BotItemHeldAnswer | string): {
  words: string
  images: readonly string[]
  files: readonly string[]
} {
  if (typeof answer === 'string') {
    // A send on its way: its images show on its comment, so their marks go (an image alone keeps it).
    return { words: stripImagePromptMarker(answer).trim() || answer, images: [], files: [] }
  }
  const { words, files } = botItemHeldAnswerShown(answer)
  // Images or files alone read as their names.
  return {
    words: words || [...answer.images, ...files].map((path) => basename(path)).join(', '),
    images: answer.images,
    files
  }
}

export function BotItemFoldedLine({
  question,
  answer = '',
  skipped = false,
  onOpen
}: {
  question: string
  answer?: BotItemHeldAnswer | string
  skipped?: boolean
  onOpen?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = botItemQuestionLine(question)
  const shown = botItemShownAnswer(answer)
  const { images, files } = shown
  const words = skipped ? t('bots.items.ask.skipped', 'Skipped') : shown.words
  return (
    <div>
      <div className="flex min-h-7 w-full min-w-0 items-start gap-2.5 py-1 text-[13px] leading-[19px] @max-[252px]/item-activity:py-0">
        {/* On the key column: the check's box matches the reply rows' key width and gap. */}
        <span className="flex h-[19px] w-4.5 shrink-0 items-center justify-center">
          {skipped ? (
            <Minus aria-hidden className="size-3.5 text-muted-foreground" />
          ) : (
            <Check aria-hidden className="size-3.5 text-theme-accent" />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-xs leading-[19px]">
            <span className="min-w-0 flex-1 truncate text-muted-foreground" title={label}>
              {label}
            </span>
            {onOpen ? (
              <Button
                type="button"
                size="inlineText"
                variant="link-muted"
                aria-label={t(
                  'bots.items.ask.changeAnswer',
                  '{{question}}: {{answer}}. Change answer',
                  { question: label.replace(/[?:：？\s]+$/u, ''), answer: words }
                )}
                onClick={onOpen}
              >
                {t('bots.items.ask.change', 'Change')}
              </Button>
            ) : null}
          </div>
          <span
            title={words}
            className={cn(
              'line-clamp-2 [overflow-wrap:anywhere]',
              skipped ? 'text-muted-foreground' : 'text-foreground'
            )}
          >
            {words}
          </span>
        </div>
      </div>
      {/* Under the answer, past the check. */}
      <BotItemHeldAnswerAttachments images={images} files={files} className="pl-7" />
    </div>
  )
}

export function BotItemHeldAnswerAttachments({
  images,
  files,
  className
}: {
  images: readonly string[]
  files: readonly string[]
  className?: string
}): React.JSX.Element | null {
  const target = useContext(NativeChatMarkdownImageOwnerContext)?.runtimeContext?.target
  if (images.length === 0 && files.length === 0) {
    return null
  }
  const hostEnvironmentId = (target && runtimeTargetEnvironmentId(target)) ?? undefined
  return (
    <div className={className}>
      {images.length > 0 ? (
        <div className="mt-1.5 flex flex-wrap gap-2">
          {images.map((path, index) => (
            <NativeChatImageAttachmentPreview
              key={path}
              attachment={{ id: path, path }}
              hostEnvironmentId={hostEnvironmentId}
              number={index + 1}
            />
          ))}
        </div>
      ) : null}
      <BotItemCommentFiles paths={files} />
    </div>
  )
}
