// An open question's answers: one row per quick reply, the recommended one first, starred, on the
// card's surface, then an Other… field. Keys 1–n pick a row and n+1 goes to the field while
// the item's pane has focus outside any text field; Enter in an empty field picks the recommended reply.
// A pick-several question (`multi`) renders checkboxes and toggles rows on click or key 1–n until
// Send/Next (or Enter in Other…) submits every checked option and any typed text as one reply.
import { useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import {
  botItemPicksText,
  type BotItemQuickReply
} from '../../../../../../shared/bots/items/bot-item-ask'
import { BOT_ITEM_CHOICES_ATTRIBUTE } from '../comments/bot-item-comment-typing'
import { QUICK_REPLY_ROW, QuickReplyKey } from './BotItemQuickReplyKey'
import { BotItemQuickReplyOption } from './BotItemQuickReplyOption'
import { BotItemQuickReplyOtherField } from './BotItemQuickReplyOtherField'
import { BotItemQuickReplySubmitButton } from './BotItemQuickReplySubmitButton'
import { useQuickReplyPaneKeys } from './bot-item-quick-reply-nav'
import { useBotItemOtherDictation } from './use-bot-item-other-dictation'

const EMPTY_CHECKS: ReadonlySet<string> = new Set()

/** An open question's rows: a tinted block on the body's edges, under the question. */
export const BOT_ITEM_OPEN_QUESTION_BLOCK =
  'rounded-[10px] border border-border bg-foreground/[0.035] p-2 dark:bg-foreground/[0.04]'

/** The open question's words, flush with the body above its rows. */
export const BOT_ITEM_OPEN_QUESTION_TEXT = 'mb-2.5 font-semibold [&_p]:font-semibold'

/** Recommended first; the others keep the agent's order. */
export function orderedReplies(replies: readonly BotItemQuickReply[]): BotItemQuickReply[] {
  return [...replies.filter((reply) => reply.recommended), ...replies.filter((r) => !r.recommended)]
}

export function BotItemQuickReplyRows({
  question,
  quickReplies,
  multi = false,
  sendDisabled = false,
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
  /** Immediate network sends are unavailable; Other… drafting and multi-select checkboxes stay enabled. */
  sendDisabled?: boolean
  /** `edit`: Alt- or Shift-click, the reply's words into the comment box to add to first. */
  onPick: (reply: BotItemQuickReply, edit: boolean) => void
  /** Action button shown below multi-select rows; `'none'` when a parent footer already owns Send. */
  multiAction?: 'send' | 'next' | 'none'
  /** Controlled checked labels, when the parent owns them (e.g. footer Send in multi-question asks). */
  checked?: ReadonlySet<string>
  onCheckedChange?: (update: (previous: ReadonlySet<string>) => ReadonlySet<string>) => void
  onOther: (words: string) => boolean | void
  /** Answer in the comment box instead, which can attach files: it names this question again. The
   *  only way for a question with no replies; Shift- or Alt-Enter in Other… otherwise. Absent where
   *  there is no box: those keys then do nothing. */
  onAnswerInBox?: (words: string) => void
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
  const optionButtons = useRef<(HTMLButtonElement | null)[]>([])
  const otherRow = useRef<HTMLDivElement | null>(null)
  const field = useRef<HTMLTextAreaElement | null>(null)
  const isMac = getShortcutPlatform() === 'darwin'
  const replies = orderedReplies(quickReplies)
  const recommended = replies.find((reply) => reply.recommended) ?? null
  const otherKey = replies.length + 1
  const canSubmitMulti = checked.size > 0 || other.trim().length > 0
  const otherDictation = useBotItemOtherDictation({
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
      if (sendDisabled) {
        return
      }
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
    if (sendDisabled && multiAction !== 'next') {
      return
    }
    const answer = multiAnswer()
    if (!answer) {
      return
    }
    if (onOther(answer) !== false) {
      clearUncontrolled()
    }
  }

  const sendToBox = (extra?: string): void => {
    if (!onAnswerInBox) {
      return
    }
    const answer = multi ? multiAnswer(extra) : other.trim()
    clearUncontrolled()
    onAnswerInBox(answer)
  }

  const activate = (reply: BotItemQuickReply, edit: boolean): void => {
    if (!edit) {
      pick(reply)
    } else if (multi) {
      sendToBox(reply.label)
    } else if (onAnswerInBox) {
      onPick(reply, true)
    }
  }

  const sendOther = (): void => {
    if (multi) {
      submitMulti()
      return
    }
    if (sendDisabled) {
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

  useQuickReplyPaneKeys({
    rows,
    optionButtons,
    field,
    isMac,
    replies,
    onPick: pick,
    onAnswerInBox
  })

  return (
    <div
      ref={rows}
      {...{ [BOT_ITEM_CHOICES_ATTRIBUTE]: otherKey }}
      role="group"
      aria-label={question}
      className={cn(BOT_ITEM_OPEN_QUESTION_BLOCK, 'flex flex-col')}
    >
      {replies.map((reply, index) => {
        const on = multi ? checked.has(reply.label) : reply.label === current
        return (
          <BotItemQuickReplyOption
            key={reply.label}
            buttonRef={(el) => {
              optionButtons.current[index] = el
            }}
            reply={reply}
            position={index + 1}
            multi={multi}
            pressed={multi || current !== undefined ? on : undefined}
            disabled={sendDisabled && !multi}
            onActivate={(edit) => activate(reply, edit)}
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
          onClick={() => onAnswerInBox?.('')}
        >
          <QuickReplyKey label={String(otherKey)} />
          <span className="min-w-0 flex-1 truncate">
            {t('bots.items.ask.yourAnswer', 'Your answer…')}
          </span>
        </button>
      ) : (
        <>
          <BotItemQuickReplyOtherField
            rowRef={otherRow}
            fieldRef={field}
            keyLabel={String(otherKey)}
            value={other}
            onChange={setOther}
            dictation={otherDictation}
            multi={multi}
            sendDisabled={sendDisabled}
            onSend={sendOther}
            onSendToBox={onAnswerInBox ? sendToBox : undefined}
          />
          {multi && multiAction !== 'none' ? (
            <BotItemQuickReplySubmitButton
              action={multiAction}
              disabled={!canSubmitMulti || (multiAction === 'send' && sendDisabled)}
              onSubmit={submitMulti}
            />
          ) : null}
        </>
      )}
    </div>
  )
}
