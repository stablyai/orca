// A line's answer folded to one row on the waiting ask's card ("✓ Label: answer"), and what a
// held answer carries besides its words: its images as the comment box's thumbnails, numbered as in
// the box, and its files as the comment card's file links.
import { useContext } from 'react'
import { Check, Minus } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { basename } from '@/lib/path'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { botItemQuestionLine } from '../../../../../../shared/bots/items/bot-item-ask'
import { sliceAtCodeUnitLimit } from '../../../../../../shared/text/surrogate-safe-text-slice'
import {
  botItemHeldAnswerShown,
  type BotItemHeldAnswer
} from '../../../../../../shared/bots/items/bot-item-held-answers'
import { stripImagePromptMarker } from '../../../../../../shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { NativeChatImageAttachmentPreview } from '../../../native-chat/attachments/chips/NativeChatImageAttachmentPreview'
import { NativeChatMarkdownImageOwnerContext } from '../../../native-chat/media/images/native-chat-markdown-image-owner'
import { BotItemCommentFiles } from '../comments/BotItemCommentFiles'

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

/** The question's first line as an answered line's label, cut short so the answer keeps the room. */
function shortLabel(question: string): string {
  // "Ship it?: yes" reads badly: the question mark goes before the colon.
  const line = botItemQuestionLine(question).replace(/[?:：？\s]+$/u, '')
  return line.length > LABEL_MAX ? `${sliceAtCodeUnitLimit(line, LABEL_MAX - 1).trimEnd()}…` : line
}
const LABEL_MAX = 24

/** "✓ Label: answer", muted, wrapping to 2 lines at most; the whole of it in the title. A reopenable
 *  pick or skipped line is clickable with a visible Change label; an answer given or on its way is
 *  not interactive. A held answer's images and files show under it. */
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
  const label = shortLabel(question)
  const shown = botItemShownAnswer(answer)
  const { images, files } = shown
  const words = skipped ? t('bots.items.ask.skipped', 'Skipped') : shown.words
  const rowContent = (
    <>
      {/* On the key column: the check's box matches the reply rows' key width and gap. */}
      <span className="flex h-[19px] w-4.5 shrink-0 items-center justify-center">
        {skipped ? (
          <Minus aria-hidden className="size-3.5 text-muted-foreground" />
        ) : (
          <Check aria-hidden className="size-3.5 text-theme-accent" />
        )}
      </span>
      <span
        title={`${botItemQuestionLine(question)}: ${words}`}
        className={cn(
          'line-clamp-2 min-w-0 flex-1 [overflow-wrap:anywhere]',
          skipped ? 'text-muted-foreground' : 'text-foreground'
        )}
      >
        <span className="text-muted-foreground">{label}:</span> {words}
      </span>
      {onOpen ? (
        <span
          aria-hidden
          className="shrink-0 text-xs leading-[19px] text-muted-foreground transition-colors group-hover/answer:text-foreground group-focus-visible/answer:text-foreground"
        >
          {t('bots.items.ask.change', 'Change')}
        </span>
      ) : null}
    </>
  )
  return (
    <div>
      {onOpen ? (
        <button
          type="button"
          aria-label={t('bots.items.ask.changeAnswer', '{{question}}: {{answer}}. Change answer', {
            question: label,
            answer: words
          })}
          className="group/answer -mx-1.5 flex min-h-7 w-[calc(100%+var(--spacing)*3)] min-w-0 cursor-pointer items-start gap-2.5 rounded-md px-1.5 py-1 text-left text-[13px] leading-[19px] transition-colors outline-none hover:bg-foreground/5 focus-visible:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50"
          onClick={onOpen}
        >
          {rowContent}
        </button>
      ) : (
        <div className="flex min-h-7 w-full min-w-0 items-start gap-2.5 py-1 text-[13px] leading-[19px]">
          {rowContent}
        </div>
      )}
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
