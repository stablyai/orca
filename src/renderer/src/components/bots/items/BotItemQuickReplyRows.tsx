// An open question's answers: one row per quick reply, the recommended one first, starred, on the
// card's surface, then an Other… field. Keys 1–n pick a row and n+1 goes to the field while
// the item's pane has focus outside any text field; Enter in an empty field picks the recommended reply.
// A pick-several question (`multi`) renders checkboxes and toggles rows on click or key 1–n until
// Send/Next (or Enter in Other…) submits every checked option and any typed text as one reply.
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
import { NativeChatDictationButton } from '../../native-chat/composer/controls/NativeChatDictationButton'
import { useNativeChatDictation } from '../../native-chat/composer/editor/use-native-chat-dictation'

const EMPTY_CHECKS: ReadonlySet<string> = new Set()

export type BotItemQuestionSurface = 'item' | 'popover'

const OPTION_ROW =
  'flex min-h-[34px] w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-[13px] leading-[19px]'
const POPOVER_OPTION_ROW =
  'flex min-h-8 w-[calc(100%+16px)] -mx-2 items-start gap-2 rounded-md px-2 py-1.5 text-left text-[13px] leading-[19px]'
const OTHER_ROW =
  'flex min-h-[34px] w-full items-center gap-2 rounded-md px-2 text-left text-[13px] leading-[19px]'
const POPOVER_OTHER_ROW =
  'flex h-8 min-h-8 w-[calc(100%+16px)] -mx-2 items-center gap-2 rounded-md px-2 text-left text-[13px] leading-[19px]'

/** An open question's rows: a tinted block on the body's edges, under the question. */
export const BOT_ITEM_OPEN_QUESTION_BLOCK =
  'rounded-[10px] border border-border bg-foreground/[0.035] p-2 dark:bg-foreground/[0.04]'

/** The open question's words, flush with the body above its rows. */
export const BOT_ITEM_OPEN_QUESTION_TEXT = 'mb-1.5 font-semibold [&_p]:font-semibold'

function Key({ label, className }: { label: string; className?: string }): React.JSX.Element {
  return (
    <ShortcutKeyCombo
      keys={[label]}
      size="compact"
      className={cn('shrink-0', className)}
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
  onOther,
  onAnswerInBox,
  current,
  other: draft,
  onOtherChange,
  rowsRef,
  surface = 'item'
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
  onOther: (words: string) => void
  /** Answer in the comment box instead, which can attach files: it names this question again. The
   *  only way for a question with no replies; Shift- or Alt-Enter in Other… otherwise. */
  onAnswerInBox: (words: string) => void
  /** The reply picked before, on a line reopened to change it. */
  current?: string
  /** The Other… field's words, when the caller keeps them across its own changes. */
  other?: string
  onOtherChange?: (words: string) => void
  rowsRef?: React.RefObject<HTMLDivElement | null>
  /** Popover flattens rows directly onto the popover surface without an inner well or recommended fill. */
  surface?: BotItemQuestionSurface
}): React.JSX.Element {
  const isPopover = surface === 'popover'
  const optionRowClass = isPopover ? POPOVER_OPTION_ROW : OPTION_ROW
  const otherRowClass = isPopover ? POPOVER_OTHER_ROW : OTHER_ROW
  const t = useTranslate()
  const [ownOther, setOwnOther] = useState('')
  const [ownChecked, setOwnChecked] = useState<ReadonlySet<string>>(EMPTY_CHECKS)
  const checked = heldChecks ?? ownChecked
  const setChecked = onCheckedChange ?? setOwnChecked
  const other = draft ?? ownOther
  const setOther = onOtherChange ?? setOwnOther
  const ownRows = useRef<HTMLDivElement | null>(null)
  const rows = rowsRef ?? ownRows
  const field = useRef<HTMLInputElement | null>(null)
  const dictation = useNativeChatDictation(field, false)
  const replies = orderedReplies(quickReplies)
  const recommended = replies.find((reply) => reply.recommended) ?? null
  const suggested = t('bots.items.ask.suggested', 'Suggested')
  const otherKey = replies.length + 1
  const canSubmitMulti = checked.size > 0 || other.trim().length > 0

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
    clearUncontrolled()
    onOther(answer)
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
      clearUncontrolled()
      onOther(words)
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
      if (replies.length === 0 && !isPopover) {
        onAnswerInBox('')
      } else {
        field.current?.focus()
      }
    }
  })
  useEffect(() => {
    const node = rows.current
    // Outside an item's pane or chat popover, only keys from inside the rows count.
    const scope =
      node?.closest<HTMLElement>('[data-bot-item-pane], [data-worker-dock-panel]') ?? node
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
      className={cn('flex flex-col', isPopover ? 'mt-0.5 gap-px' : 'mt-1.5')}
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
              optionRowClass,
              'outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
              isPopover
                ? multi && on
                  ? 'bg-foreground/[0.06] hover:bg-foreground/[0.08] dark:bg-foreground/[0.08] dark:hover:bg-foreground/[0.11]'
                  : 'hover:bg-foreground/[0.06]'
                : // The suggested row takes the card's own surface, lifted off the block's tint.
                  reply.recommended
                  ? 'bg-background hover:bg-background/70 dark:bg-muted dark:hover:bg-muted/70'
                  : multi && on
                    ? 'bg-foreground/[0.06] hover:bg-foreground/[0.08] dark:bg-foreground/[0.08] dark:hover:bg-foreground/[0.11]'
                    : 'hover:bg-foreground/5'
            )}
            onClick={(event) => {
              if (!isPopover && (event.altKey || event.shiftKey)) {
                if (multi) {
                  sendToBox(reply.label)
                } else {
                  onPick(reply, true)
                }
              } else {
                pick(reply)
              }
            }}
          >
            <Key label={String(index + 1)} className="mt-px" />
            {multi ? (
              <span
                aria-hidden
                className={cn(
                  'mt-[3px] flex size-3.5 shrink-0 items-center justify-center rounded-[4px] border',
                  on
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-muted-foreground/45 bg-background dark:border-muted-foreground/60'
                )}
              >
                {on ? <Check className="size-2.5" strokeWidth={3} /> : null}
              </span>
            ) : null}
            <span className="min-w-0 flex-1 whitespace-normal [overflow-wrap:anywhere] text-foreground">
              {reply.label}
            </span>
            {reply.recommended ? (
              <span title={suggested} className="mt-0.5 flex flex-none">
                <Star
                  role="img"
                  aria-label={suggested}
                  className="size-3.5 fill-current text-theme-accent"
                />
              </span>
            ) : null}
            {!multi && on ? (
              <Check aria-hidden className="mt-0.5 size-3.5 shrink-0 text-theme-accent" />
            ) : null}
          </button>
        )
      })}
      {replies.length === 0 && !isPopover ? (
        // No replies: the comment box is the answer field, as it takes files too.
        <button
          type="button"
          className={cn(
            otherRowClass,
            'text-muted-foreground outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/50'
          )}
          onClick={() => onAnswerInBox('')}
        >
          <Key label={String(otherKey)} />
          <span className="min-w-0 flex-1 truncate">
            {t('bots.items.ask.yourAnswer', 'Your answer…')}
          </span>
        </button>
      ) : (
        <>
          {/* Clicking anywhere on the row types into it, as on a field. */}
          <div
            className={cn(
              otherRowClass,
              isPopover
                ? 'cursor-text focus-within:bg-foreground/[0.06] hover:bg-foreground/[0.06]'
                : 'cursor-text focus-within:bg-foreground/5 hover:bg-foreground/5'
            )}
            onPointerDown={(event) => {
              if (event.target !== field.current) {
                event.preventDefault()
                field.current?.focus()
              }
            }}
          >
            <Key label={String(otherKey)} />
            <input
              ref={field}
              value={other}
              aria-label={t('bots.items.ask.otherLabel', 'Other answer')}
              title={
                isPopover
                  ? undefined
                  : t(
                      'bots.items.ask.otherToBox',
                      'Shift+Enter answers in the comment box, to attach files'
                    )
              }
              placeholder={
                replies.length === 0
                  ? t('bots.items.ask.yourAnswer', 'Your answer…')
                  : t('bots.items.ask.other', 'Other…')
              }
              className={cn(
                'min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground',
                isPopover ? 'h-8' : 'h-[34px]'
              )}
              onChange={(event) => setOther(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || isImeOwnedKeyboardEvent(event)) {
                  return
                }
                event.preventDefault()
                if (!isPopover && (event.shiftKey || event.altKey)) {
                  // The words go after the box's own draft, which stays.
                  sendToBox()
                } else {
                  sendOther()
                }
              }}
            />
            <NativeChatDictationButton
              disabled={dictation.dictationDisabled}
              isDictating={dictation.isDictating}
              isHoldMode={dictation.isDictationHoldMode}
              onToggle={dictation.toggleDictation}
              onHoldStart={dictation.startHoldDictation}
              onHoldEnd={dictation.stopHoldDictation}
            />
            {!multi && other.trim() ? (
              <button
                type="button"
                aria-label={t('bots.items.ask.sendOther', 'Send answer')}
                className="shrink-0 rounded outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                onClick={sendOther}
              >
                <Key label="↵" />
              </button>
            ) : null}
          </div>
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
