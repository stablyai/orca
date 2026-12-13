// An open question's answers: one row per quick reply, the recommended one first, starred, on the
// card's surface, then an Other… field. Keys 1–n pick a row and n+1 goes to the field while
// the item's pane has focus outside any text field; Enter in an empty field picks the recommended reply.
// A pick-several question (`multi`) renders checkboxes and toggles rows on click or key 1–n until
// Send/Next (or Enter in Other…) submits every checked option and any typed text as one reply.
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { botItemPicksText, type BotItemQuickReply } from '../../../../../shared/bots/bot-item-ask'
import { BOT_ITEM_CHOICES_ATTRIBUTE } from './bot-item-comment-typing'
import { BotItemQuickReplyOption, QUICK_REPLY_ROW, QuickReplyKey } from './BotItemQuickReplyOption'
import { BotItemQuickReplyOtherRow } from './BotItemQuickReplyOtherRow'
import { useBotItemOtherDictation } from './use-bot-item-other-dictation'

const EMPTY_CHECKS: ReadonlySet<string> = new Set()

/** An open question's rows: a tinted block on the body's edges, under the question. */
export const BOT_ITEM_OPEN_QUESTION_BLOCK =
  'rounded-[10px] border border-border bg-foreground/[0.035] p-2 dark:bg-foreground/[0.04]'

/** The open question's words, flush with the body above its rows. */
export const BOT_ITEM_OPEN_QUESTION_TEXT = 'mb-1.5 font-semibold [&_p]:font-semibold'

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
  onOther,
  onAnswerInBox,
  current,
  other: draft,
  onOtherChange,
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
  onOther: (words: string) => boolean | void
  /** Answer in the comment box instead, which can attach files: it names this question again. The
   *  only way for a question with no replies; Shift- or Alt-Enter in Other… otherwise. */
  onAnswerInBox: (words: string) => void
  /** The reply picked before, on a line reopened to change it. */
  current?: string
  /** The Other… field's words, when the caller keeps them across its own changes. */
  other?: string
  onOtherChange?: (words: string) => void
  rowsRef?: React.RefObject<HTMLDivElement | null>
}): React.JSX.Element {
  const t = useTranslate()
  const [ownOther, setOwnOther] = useState('')
  const [ownChecked, setOwnChecked] = useState<ReadonlySet<string>>(EMPTY_CHECKS)
  const checked = heldChecks ?? ownChecked
  const setChecked = onCheckedChange ?? setOwnChecked
  const other = draft ?? ownOther
  const setOther = onOtherChange ?? setOwnOther
  const ownRows = useRef<HTMLDivElement | null>(null)
  const rows = rowsRef ?? ownRows
  const otherRow = useRef<HTMLDivElement | null>(null)
  const field = useRef<HTMLTextAreaElement | null>(null)
  const replies = orderedReplies(quickReplies)
  const recommended = replies.find((reply) => reply.recommended) ?? null
  const suggested = t('bots.items.ask.suggested', 'Suggested')
  const otherKey = replies.length + 1
  const canSubmitMulti = checked.size > 0 || other.trim().length > 0
  const dictation = useBotItemOtherDictation({
    rowRef: otherRow,
    fieldRef: field,
    value: other,
    onChange: setOther,
    active: replies.length > 0
  })

  const multiAnswer = (extra?: string): string => {
    const selected = extra && !checked.has(extra) ? new Set([...checked, extra]) : checked
    return botItemPicksText(quickReplies, selected, other)
  }

  const clearUncontrolled = (): void => {
    if (!onOtherChange) {
      setOwnOther('')
    }
    if (multi && !onCheckedChange) {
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

  const submitMulti = (): void => {
    const answer = multiAnswer()
    if (!answer) {
      return
    }
    if (onOther(answer) !== false) {
      clearUncontrolled()
    }
  }

  const sendToBox = (extra?: string): void => {
    const answer = multi ? multiAnswer(extra) : other.trim()
    clearUncontrolled()
    onAnswerInBox(answer)
  }

  const sendOther = (): void => {
    if (multi) {
      submitMulti()
      return
    }
    const words = other.trim()
    if (words) {
      // A controlled field is cleared by its owner once the answer is taken.
      if (onOther(words) !== false) {
        clearUncontrolled()
      }
    } else if (recommended) {
      pick(recommended)
    }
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
      // Prevented, or the digit lands in the field it just focused.
      event.preventDefault()
      if (replies.length === 0) {
        onAnswerInBox('')
      } else {
        field.current?.focus()
      }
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
      {...{ [BOT_ITEM_CHOICES_ATTRIBUTE]: otherKey }}
      role="group"
      aria-label={question}
      className="mt-1.5 flex flex-col"
    >
      {replies.map((reply, index) => {
        const on = multi ? checked.has(reply.label) : reply.label === current
        return (
          <BotItemQuickReplyOption
            key={reply.label}
            reply={reply}
            index={index}
            multi={multi}
            on={on}
            pressed={multi || current !== undefined ? on : undefined}
            suggested={suggested}
            onClick={(event) => {
              if (event.altKey || event.shiftKey) {
                if (multi) {
                  sendToBox(reply.label)
                } else {
                  onPick(reply, true)
                }
              } else {
                pick(reply)
              }
            }}
          />
        )
      })}
      {replies.length === 0 ? (
        // No replies: the comment box is the answer field, as it takes files too.
        <button
          type="button"
          className={cn(
            QUICK_REPLY_ROW,
            'text-muted-foreground outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/50'
          )}
          onClick={() => onAnswerInBox('')}
        >
          <QuickReplyKey label={String(otherKey)} />
          <span className="min-w-0 flex-1 truncate">
            {t('bots.items.ask.yourAnswer', 'Your answer…')}
          </span>
        </button>
      ) : (
        <>
          <BotItemQuickReplyOtherRow
            rowRef={otherRow}
            fieldRef={field}
            otherKey={otherKey}
            value={other}
            onChange={setOther}
            dictation={dictation}
            showSend={!multi && other.trim().length > 0}
            onSend={sendOther}
            onSendToBox={() => sendToBox()}
          />
          {multi && multiAction !== 'none' ? (
            <div className="mt-2 flex justify-end">
              <Button
                type="button"
                size="sm"
                variant={multiAction === 'next' ? 'outline' : 'default'}
                className="shrink-0"
                disabled={!canSubmitMulti}
                onClick={submitMulti}
              >
                {multiAction === 'next'
                  ? t('components.native-chat.question.next', 'Next')
                  : t('bots.items.ask.send', 'Send')}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </div>
  )
}
