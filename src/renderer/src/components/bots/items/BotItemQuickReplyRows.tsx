// An open question's answers: one row per quick reply, the recommended one first, starred, on the
// card's surface, then Type your answer…, which answers in the comment box (it takes files too), so
// the ask has one text field. Keys 1–n pick a row and n+1 goes to the box while the item's pane has
// focus outside any text field.
import { useEffect, useEffectEvent, useRef } from 'react'
import { Check, Star } from 'lucide-react'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { BotItemQuickReply } from '../../../../../shared/bots/bot-item-ask'
import { BOT_ITEM_CHOICES_ATTRIBUTE } from './bot-item-comment-typing'

const ROW =
  'flex min-h-[34px] w-full items-center gap-2 rounded-md px-2 text-left text-[13px] leading-[19px]'

/** An open question and its rows: a tinted block inset from the body on both sides. */
export const BOT_ITEM_OPEN_QUESTION_BLOCK =
  'mx-2 rounded-[10px] border border-border bg-foreground/[0.035] p-2 dark:bg-foreground/[0.04]'

/** The open question's words, on the rows' key column. */
export const BOT_ITEM_OPEN_QUESTION_TEXT = 'px-2 pt-0.5 font-semibold [&_p]:font-semibold'

function Key({ label }: { label: string }): React.JSX.Element {
  return (
    <ShortcutKeyCombo
      keys={[label]}
      size="compact"
      className="shrink-0"
      keyCapClassName="min-w-4.5"
    />
  )
}

/** Recommended first; the others keep the agent's order. */
function orderedReplies(replies: readonly BotItemQuickReply[]): BotItemQuickReply[] {
  return [...replies.filter((reply) => reply.recommended), ...replies.filter((r) => !r.recommended)]
}

export function BotItemQuickReplyRows({
  question,
  quickReplies,
  onPick,
  onAnswerInBox,
  current,
  rowsRef
}: {
  question: string
  quickReplies: readonly BotItemQuickReply[]
  /** `edit`: Alt- or Shift-click, the reply's words into the comment box to add to first. */
  onPick: (reply: BotItemQuickReply, edit: boolean) => void
  /** Answer in your own words in the comment box, which names this question again. */
  onAnswerInBox: () => void
  /** The reply picked before, on a line reopened to change it. */
  current?: string
  rowsRef?: React.RefObject<HTMLDivElement | null>
}): React.JSX.Element {
  const t = useTranslate()
  const ownRows = useRef<HTMLDivElement | null>(null)
  const rows = rowsRef ?? ownRows
  const replies = orderedReplies(quickReplies)
  const suggested = t('bots.items.ask.suggested', 'Suggested')
  const answerKey = replies.length + 1
  const pick = (reply: BotItemQuickReply): void => onPick(reply, false)

  const onPaneKey = useEffectEvent((event: KeyboardEvent): void => {
    const node = rows.current
    if (
      !node ||
      event.defaultPrevented ||
      event.repeat ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey ||
      isImeOwnedKeyboardEvent(event) ||
      isEditableTarget(event.target) ||
      !/^[1-9]$/.test(event.key) ||
      // Offline, the pane's fieldset disables every control here.
      node.closest('fieldset')?.disabled
    ) {
      return
    }
    const index = Number(event.key) - 1
    if (index < replies.length) {
      event.preventDefault()
      pick(replies[index]!)
    } else if (index === replies.length) {
      // Prevented, or the digit lands in the box it just focused.
      event.preventDefault()
      onAnswerInBox()
    }
  })
  useEffect(() => {
    const node = rows.current
    // Outside an item's pane (a demo), only keys from inside the rows count.
    const scope = node?.closest<HTMLElement>('[data-bot-item-pane]') ?? node
    if (!scope) {
      return
    }
    const listener = (event: KeyboardEvent): void => onPaneKey(event)
    scope.addEventListener('keydown', listener)
    return () => scope.removeEventListener('keydown', listener)
  }, [rows])

  return (
    <div
      ref={rows}
      {...{ [BOT_ITEM_CHOICES_ATTRIBUTE]: answerKey }}
      role="group"
      aria-label={question}
      className="mt-1.5 flex flex-col"
    >
      {replies.map((reply, index) => (
        <button
          key={reply.label}
          type="button"
          aria-pressed={current === undefined ? undefined : reply.label === current}
          title={reply.detail ? `${reply.label}\n${reply.detail}` : reply.label}
          className={cn(
            ROW,
            'outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
            // The suggested row takes the card's own surface, lifted off the block's tint.
            reply.recommended
              ? 'bg-background hover:bg-background/70 dark:bg-muted dark:hover:bg-muted/70'
              : 'hover:bg-foreground/5'
          )}
          onClick={(event) => onPick(reply, event.altKey || event.shiftKey)}
        >
          <Key label={String(index + 1)} />
          <span className="min-w-0 flex-1 truncate text-foreground">{reply.label}</span>
          {reply.recommended ? (
            <span title={suggested} className="flex flex-none">
              <Star
                role="img"
                aria-label={suggested}
                className="size-3.5 fill-current text-theme-accent"
              />
            </span>
          ) : null}
          {reply.label === current ? (
            <Check aria-hidden className="size-3.5 shrink-0 text-theme-accent" />
          ) : null}
        </button>
      ))}
      <button
        type="button"
        className={cn(
          ROW,
          'text-muted-foreground outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/50'
        )}
        onClick={onAnswerInBox}
      >
        <Key label={String(answerKey)} />
        <span className="min-w-0 flex-1 truncate">
          {t('bots.items.ask.typeAnswer', 'Type your answer…')}
        </span>
      </button>
    </div>
  )
}
