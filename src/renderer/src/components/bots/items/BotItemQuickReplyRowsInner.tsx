// The open question's rows themselves: picks, checkboxes and the Other… field, with `@` in
// Other… when the shell hands it the comment box's picker. See BotItemQuickReplyRows.
import { useContext, useRef, useState } from 'react'
import { Check, Star } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { focusAtEnd } from '@/lib/text-input/focus/editable-target'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { botItemPicksText, type BotItemQuickReply } from '../../../../../shared/bots/bot-item-ask'
import { NativeChatDictationButton } from '../../native-chat/composer/controls/NativeChatDictationButton'
import { NativeChatComposerMenus } from '../../native-chat/composer/pickers/NativeChatComposerMenus'
import { BOT_ITEM_CHOICES_ATTRIBUTE } from './bot-item-comment-typing'
import { BotItemQuickReplyKey as Key } from './bot-item-quick-reply-key'
import { BotItemOtherMentionsContext } from './bot-item-other-mentions'
import { useQuickReplyPaneKeys } from './bot-item-quick-reply-nav'
import { useBotItemOtherDictation } from './use-bot-item-other-dictation'

const EMPTY_CHECKS: ReadonlySet<string> = new Set()

const ROW =
  'flex min-h-[34px] w-full items-center gap-2 rounded-md px-2 text-left text-[13px] leading-[19px]'
const OPTION_SLOT = 'flex h-[19px] shrink-0 items-center'

/** An open question's rows: a tinted block on the body's edges, under the question. */
const BOT_ITEM_OPEN_QUESTION_BLOCK =
  'rounded-[10px] border border-border bg-foreground/[0.035] p-2 dark:bg-foreground/[0.04]'

/** The open question's words, flush with the body above its rows. */
export const BOT_ITEM_OPEN_QUESTION_TEXT = 'mb-1.5 font-semibold [&_p]:font-semibold'

/** Recommended first; the others keep the agent's order. */
export function orderedReplies(replies: readonly BotItemQuickReply[]): BotItemQuickReply[] {
  return [...replies.filter((reply) => reply.recommended), ...replies.filter((r) => !r.recommended)]
}

export type BotItemQuickReplyRowsInnerProps = {
  question: string
  quickReplies: readonly BotItemQuickReply[]
  /** The agent asked for several picks (`--multi`): rows toggle checkboxes until submitted together. */
  multi?: boolean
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
   *  only way for a question with no replies; Shift- or Alt-Enter in Other… otherwise. */
  onAnswerInBox: (words: string) => void
  /** The reply picked before, on a line reopened to change it. */
  current?: string
  rowsRef?: React.RefObject<HTMLDivElement | null>
  other: string
  setOther: (words: string) => void
  clearOtherOnSubmit: boolean
}
export function BotItemQuickReplyRowsInner({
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
  other,
  setOther,
  clearOtherOnSubmit,
  rowsRef
}: BotItemQuickReplyRowsInnerProps): React.JSX.Element {
  const heldMentions = useContext(BotItemOtherMentionsContext)
  const otherMentions = heldMentions?.mentions
  const t = useTranslate()
  const [ownChecked, setOwnChecked] = useState<ReadonlySet<string>>(EMPTY_CHECKS)
  const checked = heldChecks ?? ownChecked
  const setChecked = onCheckedChange ?? setOwnChecked
  const ownRows = useRef<HTMLDivElement | null>(null)
  const rows = rowsRef ?? ownRows
  const optionButtons = useRef<(HTMLButtonElement | null)[]>([])
  const otherRow = useRef<HTMLDivElement | null>(null)
  const ownField = useRef<HTMLTextAreaElement | null>(null)
  const field = heldMentions?.fieldRef ?? ownField
  const isMac = getShortcutPlatform() === 'darwin'
  const replies = orderedReplies(quickReplies)
  const recommended = replies.find((reply) => reply.recommended) ?? null
  const suggested = t('bots.items.ask.suggested', 'Suggested')
  const otherKey = replies.length + 1
  const canSubmitMulti = checked.size > 0 || other.trim().length > 0
  const mentionOpen = otherMentions?.autocomplete.mode === 'mention'
  const {
    dictation,
    showButton: showDictation,
    recordSelection
  } = useBotItemOtherDictation({
    rowRef: otherRow,
    fieldRef: field,
    value: other,
    onChange: (next, caret) => {
      setOther(next)
      otherMentions?.recordCaret(next, caret)
    },
    active: replies.length > 0
  })

  const multiAnswer = (extra?: string): string => {
    const selected = extra && !checked.has(extra) ? new Set([...checked, extra]) : checked
    return botItemPicksText(quickReplies, selected, other)
  }

  const clearUncontrolled = (): void => {
    if (clearOtherOnSubmit) {
      setOther('')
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
    const answer = multi ? multiAnswer(extra) : other.trim()
    clearUncontrolled()
    onAnswerInBox(answer)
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

  useQuickReplyPaneKeys({ rows, optionButtons, field, isMac, replies, onPick: pick, onAnswerInBox })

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
          <button
            key={reply.label}
            ref={(el) => {
              optionButtons.current[index] = el
            }}
            type="button"
            disabled={sendDisabled && !multi}
            aria-pressed={multi || current !== undefined ? on : undefined}
            className={cn(
              ROW,
              'items-start py-[7.5px] outline-none focus:relative focus:z-10 focus:ring-2 focus:ring-ring/50 disabled:pointer-events-none disabled:opacity-50',
              // The suggested row takes the card's own surface, lifted off the block's tint.
              reply.recommended
                ? 'bg-background hover:bg-background/70 dark:bg-muted dark:hover:bg-muted/70'
                : multi && on
                  ? 'bg-foreground/[0.06] hover:bg-foreground/[0.08] focus:bg-foreground/[0.08] dark:bg-foreground/[0.08] dark:hover:bg-foreground/[0.11] dark:focus:bg-foreground/[0.11]'
                  : 'hover:bg-foreground/5 focus:bg-foreground/5'
            )}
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
          >
            <span className={OPTION_SLOT}>
              <Key label={String(index + 1)} />
            </span>
            {multi ? (
              <span aria-hidden className={OPTION_SLOT}>
                <span
                  className={cn(
                    'flex size-3.5 items-center justify-center rounded-[4px] border',
                    on
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-muted-foreground/45 bg-background dark:border-muted-foreground/60'
                  )}
                >
                  {on ? <Check className="size-2.5" strokeWidth={3} /> : null}
                </span>
              </span>
            ) : null}
            <span className="min-w-0 flex-1">
              <span className="block break-words text-foreground">{reply.label}</span>
              {reply.detail ? (
                <span className="block break-words text-xs text-muted-foreground">
                  {reply.detail}
                </span>
              ) : null}
            </span>
            {reply.recommended ? (
              <span title={suggested} className={OPTION_SLOT}>
                <Star
                  role="img"
                  aria-label={suggested}
                  className="size-3.5 fill-current text-theme-accent"
                />
              </span>
            ) : null}
            {!multi && on ? (
              <span aria-hidden className={OPTION_SLOT}>
                <Check className="size-3.5 text-theme-accent" />
              </span>
            ) : null}
          </button>
        )
      })}
      {replies.length === 0 ? (
        // No replies: the comment box is the answer field, as it takes files too.
        <button
          type="button"
          className={cn(
            ROW,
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
            ref={otherRow}
            className={cn(
              ROW,
              'relative cursor-text items-start py-[7.5px] focus-within:bg-foreground/5 focus-within:ring-2 focus-within:ring-ring/50 hover:bg-foreground/5'
            )}
            onPointerDown={(event) => {
              if (
                event.target !== field.current &&
                !(event.target instanceof Element && event.target.closest('button'))
              ) {
                event.preventDefault()
                focusAtEnd(field.current)
              }
            }}
          >
            {otherMentions ? (
              <NativeChatComposerMenus
                autocomplete={otherMentions.autocomplete}
                mention={otherMentions.listed}
                activeIndex={otherMentions.activeIndex}
                listboxId={otherMentions.listboxId}
                onChooseItem={() => {}}
                onRetrySkills={() => {}}
                onChooseMention={otherMentions.chooseMention}
                onHoverMention={otherMentions.hoverMention}
              />
            ) : null}
            <span className={OPTION_SLOT}>
              <Key label={String(otherKey)} />
            </span>
            <ImeTextarea
              ref={field}
              rows={1}
              dir="auto"
              value={other}
              aria-label={t('bots.items.ask.otherLabel', 'Other answer')}
              data-other-mentions-open={mentionOpen || undefined}
              aria-autocomplete={otherMentions ? 'list' : undefined}
              aria-activedescendant={otherMentions?.activeOptionId}
              aria-controls={mentionOpen ? otherMentions?.listboxId : undefined}
              title={t(
                'bots.items.ask.otherToBox',
                'Shift+Enter answers in the comment box, to attach files'
              )}
              placeholder={t('bots.items.ask.other', 'Other…')}
              className="scrollbar-sleek max-h-[6lh] min-h-[1lh] min-w-0 flex-1 resize-none overflow-y-auto bg-transparent text-foreground outline-none [field-sizing:content] placeholder:text-muted-foreground"
              onSelect={(event) => {
                const input = event.currentTarget
                recordSelection(input)
                otherMentions?.recordCaret(input.value, input.selectionStart)
              }}
              onChange={(event) => {
                const input = event.currentTarget
                const next = input.value.replace(/[\r\n\u2028\u2029]/g, ' ')
                if (next !== input.value) {
                  const caret = input.selectionEnd
                  input.value = next
                  input.setSelectionRange(caret, caret)
                }
                recordSelection(input, next)
                setOther(next)
                otherMentions?.recordCaret(next, input.selectionStart)
                if (
                  event.nativeEvent instanceof InputEvent &&
                  event.nativeEvent.inputType === 'insertFromPaste' &&
                  input.selectionEnd === next.length
                ) {
                  input.scrollTop = input.scrollHeight
                }
              }}
              onCompositionStart={() => otherMentions?.composition(true)}
              onCompositionEnd={() => otherMentions?.composition(false)}
              onKeyDown={(event) => {
                if (otherMentions?.keyDown(event)) {
                  return
                }
                if (event.key !== 'Enter' || isImeOwnedKeyboardEvent(event)) {
                  return
                }
                event.preventDefault()
                if (event.shiftKey || event.altKey) {
                  // The words go after the box's own draft, which stays.
                  sendToBox()
                } else if (!event.repeat) {
                  sendOther()
                }
              }}
            />
            {showDictation ? (
              <span className={OPTION_SLOT}>
                <NativeChatDictationButton
                  compact
                  disabled={dictation.dictationDisabled}
                  isDictating={dictation.isDictating}
                  isHoldMode={dictation.isDictationHoldMode}
                  onToggle={dictation.toggleDictation}
                  onHoldStart={dictation.startHoldDictation}
                  onHoldEnd={dictation.stopHoldDictation}
                />
              </span>
            ) : null}
            {!multi && other.trim() ? (
              <span className={OPTION_SLOT}>
                <button
                  type="button"
                  disabled={sendDisabled}
                  aria-label={t('bots.items.ask.sendOther', 'Send answer')}
                  className="shrink-0 rounded outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50"
                  onClick={sendOther}
                >
                  <Key label="↵" />
                </button>
              </span>
            ) : null}
          </div>
          {multi && multiAction !== 'none' ? (
            <div className="mt-2 flex justify-end">
              <Button
                type="button"
                size="sm"
                variant={multiAction === 'next' ? 'outline' : 'default'}
                className="shrink-0"
                disabled={!canSubmitMulti || (multiAction === 'send' && sendDisabled)}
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
