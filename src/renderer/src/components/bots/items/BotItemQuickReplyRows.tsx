// An open question's answers: one row per quick reply, the recommended one first, starred, on the
// card's surface, then Type your answer…, which answers in the comment box (it takes files too), so
// the ask has one text field. Keys 1–n pick a row and n+1 goes to the box while the item's pane has
// focus outside any text field. A pick-several question (`multi`) renders checkboxes: rows toggle on
// click or key 1–n until Send or Next submits them, or the box's Enter sends them before its words.
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Check, Star } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { botItemPicksText, type BotItemQuickReply } from '../../../../../shared/bots/bot-item-ask'
import { BOT_ITEM_CHOICES_ATTRIBUTE } from './bot-item-comment-typing'

const EMPTY_CHECKS: ReadonlySet<string> = new Set()

const ROW =
  'flex min-h-[34px] w-full items-center gap-2 rounded-md px-2 text-left text-[13px] leading-[19px]'

/** An open question and its rows: a tinted block on the body's edges. */
export const BOT_ITEM_OPEN_QUESTION_BLOCK =
  'rounded-[10px] border border-border bg-foreground/[0.035] p-2 dark:bg-foreground/[0.04]'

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
  multi = false,
  onPick,
  multiAction = 'send',
  checked: heldChecks,
  onCheckedChange,
  onSendChecked,
  canSubmit,
  onAnswerInBox,
  current,
  rowsRef
}: {
  question: string
  quickReplies: readonly BotItemQuickReply[]
  /** The agent asked for several picks (`--multi`): rows toggle checkboxes until submitted together. */
  multi?: boolean
  /** `edit`: Alt- or Shift-click, the reply's words into the comment box to add to first. */
  onPick: (reply: BotItemQuickReply, edit: boolean) => void
  /** Action button shown below multi-select rows; `'none'` when a parent footer already owns Send. */
  multiAction?: 'send' | 'next' | 'none'
  /** Controlled checked labels, when the parent owns them (e.g. footer Send in multi-question asks). */
  checked?: ReadonlySet<string>
  onCheckedChange?: (update: (previous: ReadonlySet<string>) => ReadonlySet<string>) => void
  /** Multi: Send or Next submits the checked rows' words as one reply. */
  onSendChecked?: (words: string) => void
  /** Multi: Send or Next can go; by default, once a row is checked. */
  canSubmit?: boolean
  /** Answer in your own words in the comment box, which names this question again. A pick-several
   *  question's checked rows stay here, and the box's Enter sends them before its words. */
  onAnswerInBox: () => void
  /** The reply picked before, on a line reopened to change it. */
  current?: string
  rowsRef?: React.RefObject<HTMLDivElement | null>
}): React.JSX.Element {
  const t = useTranslate()
  const [ownChecked, setOwnChecked] = useState<ReadonlySet<string>>(EMPTY_CHECKS)
  const checked = heldChecks ?? ownChecked
  const setChecked = onCheckedChange ?? setOwnChecked
  const ownRows = useRef<HTMLDivElement | null>(null)
  const rows = rowsRef ?? ownRows
  const replies = orderedReplies(quickReplies)
  const suggested = t('bots.items.ask.suggested', 'Suggested')
  const answerKey = replies.length + 1
  const checkedWords = (): string => botItemPicksText(quickReplies, checked)
  const clearUncontrolled = (): void => {
    if (!onCheckedChange) {
      setOwnChecked(EMPTY_CHECKS)
    }
  }
  const pick = (reply: BotItemQuickReply): void => {
    if (!multi) {
      onPick(reply, false)
      return
    }
    setChecked((previous) => {
      const next = new Set(previous)
      if (next.has(reply.label)) {
        next.delete(reply.label)
      } else {
        next.add(reply.label)
      }
      return next
    })
  }
  const submittable = canSubmit ?? checked.size > 0
  /** `extra`: a row Alt- or Shift-clicked, checked first on a pick-several question. */
  const answerInBox = (extra?: string): void => {
    if (multi && extra && !checked.has(extra)) {
      setChecked((previous) => new Set([...previous, extra]))
    }
    onAnswerInBox()
  }
  const sendChecked = (): void => {
    if (!submittable) {
      return
    }
    const words = checkedWords()
    clearUncontrolled()
    onSendChecked?.(words)
  }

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
      answerInBox()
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
      {replies.map((reply, index) => {
        const on = multi ? checked.has(reply.label) : reply.label === current
        return (
          <button
            key={reply.label}
            type="button"
            aria-pressed={multi || current !== undefined ? on : undefined}
            title={reply.detail ? `${reply.label}\n${reply.detail}` : reply.label}
            className={cn(
              ROW,
              'outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
              // The suggested row takes the card's own surface, lifted off the block's tint.
              reply.recommended
                ? 'bg-background hover:bg-background/70 dark:bg-muted dark:hover:bg-muted/70'
                : multi && on
                  ? 'bg-foreground/[0.06] hover:bg-foreground/[0.08] dark:bg-foreground/[0.08] dark:hover:bg-foreground/[0.11]'
                  : 'hover:bg-foreground/5'
            )}
            onClick={(event) => {
              if (event.altKey || event.shiftKey) {
                if (multi) {
                  answerInBox(reply.label)
                } else {
                  onPick(reply, true)
                }
              } else {
                pick(reply)
              }
            }}
          >
            <Key label={String(index + 1)} />
            {multi ? (
              <span
                aria-hidden
                className={cn(
                  'flex size-3.5 shrink-0 items-center justify-center rounded-[4px] border',
                  on
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-muted-foreground/45 bg-background dark:border-muted-foreground/60'
                )}
              >
                {on ? <Check className="size-2.5" strokeWidth={3} /> : null}
              </span>
            ) : null}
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
            {!multi && on ? (
              <Check aria-hidden className="size-3.5 shrink-0 text-theme-accent" />
            ) : null}
          </button>
        )
      })}
      <button
        type="button"
        className={cn(
          ROW,
          'text-muted-foreground outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/50'
        )}
        onClick={() => answerInBox()}
      >
        <Key label={String(answerKey)} />
        <span className="min-w-0 flex-1 truncate">
          {t('bots.items.ask.typeAnswer', 'Type your answer…')}
        </span>
      </button>
      {multi && multiAction !== 'none' && replies.length > 0 ? (
        <div className="mt-2 flex justify-end">
          <Button
            type="button"
            size="sm"
            variant={multiAction === 'next' ? 'outline' : 'default'}
            className="shrink-0"
            disabled={!submittable}
            onClick={sendChecked}
          >
            {multiAction === 'next'
              ? t('components.native-chat.question.next', 'Next')
              : t('bots.items.ask.send', 'Send')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
