// The waiting ask of several questions, as steps: each answered or picked line folds to one muted row
// ("✓ Label: answer", Change on a pick), and only the first open line shows, bold over its reply rows.
// The answer that fills the last open line posts them all as one comment; Send posts a partial set,
// lines left open, or skipped (Skip; undone from their folded row), as no answer. A line answered, or
// sent and on its way, folds the same and stays. The comment box below still types: its Enter holds
// the words, with their images, files and skills, as the answer of the line its "Replying to" names,
// like a pick.
import { LoaderCircle } from 'lucide-react'
import { toast } from 'sonner'
import { useEffect, useEffectEvent, useLayoutEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  botItemPicksText,
  botItemQuestionLine,
  botItemSplitMultiAnswer,
  type BotItemQuestionShape
} from '#shared/bots/items/bot-item-ask'
import {
  botItemHeldAnswerIsReply,
  type BotItemHeldAnswer
} from '#shared/bots/items/bot-item-held-answers'
import { botItemHeldAnswersLimitNotice } from './bot-item-held-answers'
import { botItemOtherSeed } from './bot-item-other-drafts'
import { BotItemMarkdown } from '../BotItemMarkdown'
import { BotItemFoldedLine, botItemShownAnswer } from './BotItemFoldedAnswer'
import { BOT_ITEM_OPEN_QUESTION_TEXT, BotItemQuickReplyRows } from './BotItemQuickReplyRows'
import { useBotItemOffline } from '../bot-item-offline-context'
import {
  focusQuickReplyInView,
  isBotItemStepBackKeyEvent,
  previousReopenableQuestionIndex,
  shownQuestionIndex
} from './bot-item-quick-reply-nav'
import type { BotItemQuestionSteps, BotItemQuickReplyActions } from './use-bot-item-question-steps'

/** An answer's Markdown on its line: its first paragraph runs on after the arrow. */
const ANSWER_MARKDOWN = 'contents text-foreground/72 [&>p:first-child]:inline'

/** "Question → answer", muted: an answered line, its own words drawn as a comment is (`markdown`), or
 *  answers held for an ask the agent no longer waits on ("not sent yet"), which go into the comment
 *  box on click. */
export function BotItemAnswerLine({
  question,
  words,
  markdown,
  onClick
}: {
  question: string
  words: string
  markdown?: boolean
  onClick?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const line =
    'block w-full text-left text-[13px] leading-[19px] text-muted-foreground [overflow-wrap:anywhere]'
  const lead = `${botItemQuestionLine(question)} → `
  const answerClass = 'text-foreground/72'
  return onClick ? (
    <button
      type="button"
      className={cn(
        line,
        'rounded-sm outline-none hover:[&>span]:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50'
      )}
      onClick={onClick}
    >
      {lead}
      <span className={answerClass}>{words}</span>
      {' · '}
      {t('bots.items.ask.notSentYet', 'not sent yet')}
    </button>
  ) : (
    <div className={line}>
      {lead}
      {markdown ? (
        <BotItemMarkdown text={words} className={ANSWER_MARKDOWN} />
      ) : (
        <span className={cn(answerClass, 'whitespace-pre-line')}>{words}</span>
      )}
    </div>
  )
}

function BotItemQuestionStepFooter({
  count,
  total,
  skippedCount,
  sending,
  sendDisabled,
  canSend,
  showBack,
  backButton,
  sendButton,
  onBack,
  onBackKeyDown,
  onSend
}: {
  count: number
  total: number
  skippedCount: number
  sending: boolean
  sendDisabled: boolean
  canSend: boolean
  showBack: boolean
  backButton: React.RefObject<HTMLButtonElement | null>
  sendButton: React.RefObject<HTMLButtonElement | null>
  onBack: () => void
  onBackKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void
  onSend: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="mt-2 flex items-center gap-2">
      <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
        {skippedCount > 0
          ? t('bots.items.ask.answeredSkippedCount', '{{count}} answered, {{skipped}} skipped', {
              count,
              skipped: skippedCount
            })
          : t('bots.items.ask.answeredCount', '{{count}} of {{total}} answered', {
              count,
              total
            })}
      </span>
      <div className="flex shrink-0 items-center gap-1.5">
        {showBack ? (
          <Button
            ref={backButton}
            type="button"
            variant="ghost-muted"
            size="sm"
            disabled={sending}
            onKeyDown={onBackKeyDown}
            onClick={onBack}
          >
            {t('bots.items.ask.back', 'Back')}
          </Button>
        ) : null}
        <Button
          ref={sendButton}
          type="button"
          size="sm"
          className="shrink-0"
          disabled={sendDisabled || sending || !canSend}
          aria-busy={sending || undefined}
          onClick={onSend}
        >
          {sending ? (
            <>
              <LoaderCircle aria-hidden className="size-3 animate-spin" />
              {t('bots.items.ask.sending', 'Sending…')}
            </>
          ) : (
            t('bots.items.ask.send', 'Send')
          )}
        </Button>
      </div>
    </div>
  )
}

const EMPTY_CHECKS: ReadonlySet<string> = new Set()

export function BotItemQuestionStep({
  shape,
  answered,
  steps,
  actions,
  drafts,
  onDraftChange,
  checks,
  onChecksChange,
  onDropLine
}: {
  shape: BotItemQuestionShape
  /** Per line, the words a posted comment, or a send on its way, answered it with. */
  answered: readonly (string | null)[]
  steps: BotItemQuestionSteps
  actions: BotItemQuickReplyActions
  /** Per line, words typed in Other… and not held yet: kept by the ask's store, past a remount. */
  drafts: readonly string[]
  onDraftChange: (index: number, words: string) => void
  /** Per line, checked rows on a pick-several question before Next or Send commits them; kept by the
   *  same store as `drafts`. */
  checks: readonly (ReadonlySet<string> | undefined)[]
  onChecksChange: (
    index: number,
    next: (previous: ReadonlySet<string> | undefined) => ReadonlySet<string> | undefined
  ) => void
  /** A line's answer is held, sent or in the box: its words and checks both go. */
  onDropLine: (index: number) => void
}): React.JSX.Element {
  const t = useTranslate()
  const offline = useBotItemOffline()
  const sendDisabled = Boolean(steps.sendDisabled || offline)
  const rows = useRef<HTMLDivElement | null>(null)
  const backButton = useRef<HTMLButtonElement | null>(null)
  const sendButton = useRef<HTMLButtonElement | null>(null)
  // After a pick, focus moves on: to the next open line's first control, else to Send.
  const moveFocus = useRef(false)
  // A held answer to put back in the box once the shown line's uncommitted edits are held.
  const pendingRestore = useRef<{ index: number; pick: BotItemHeldAnswer } | null>(null)
  // A picked line reopened by Change (the steps keep it); its pick, or a new one, folds it again.
  const { picks, lines, sending, reopened, selected, skipped } = steps
  const waits = (index: number): boolean => !picks[index] && !skipped.includes(index)
  const shown = shownQuestionIndex(lines, picks, skipped, reopened, selected)
  const shownDecision = shown === undefined ? undefined : shape.decisions[shown]
  const draft = shown === undefined ? '' : (drafts[shown] ?? '').trim()
  const shownMulti = shownDecision?.multi === true
  const checkedOf = (held: ReadonlySet<string> | undefined, index: number): ReadonlySet<string> =>
    held ??
    botItemSplitMultiAnswer(shape.decisions[index]!.replies, picks[index]?.words ?? '').labels
  const shownChecked =
    shown !== undefined && shownMulti ? checkedOf(checks[shown], shown) : EMPTY_CHECKS
  const shownWords =
    shownDecision && shownMulti
      ? botItemPicksText(shownDecision.replies, shownChecked, draft)
      : draft
  const hasOtherOpen = shown !== undefined && lines.some((index) => index !== shown && waits(index))
  useLayoutEffect(() => {
    if (!moveFocus.current) {
      return
    }
    moveFocus.current = false
    const sendTarget =
      sendButton.current && !sendButton.current.disabled ? sendButton.current : null
    const fallback =
      sendTarget ??
      sendButton.current
        ?.closest('[data-bot-item-question]')
        ?.querySelector<HTMLButtonElement>('button:not(:disabled)') ??
      sendButton.current?.closest<HTMLElement>('[data-bot-item-focus-home], [data-bot-item-pane]')
    // A reopened single-pick focuses its pick so Enter keeps it; multi-pick focuses its first control
    // so Enter does not accidentally uncheck a restored row.
    focusQuickReplyInView(
      (!shownMulti ? rows.current?.querySelector<HTMLElement>('[aria-pressed="true"]') : null) ??
        (reopened === null || shownMulti
          ? null
          : rows.current?.querySelector<HTMLElement>('textarea')) ??
        rows.current?.querySelector<HTMLElement>(
          'button:not(:disabled), textarea:not(:disabled)'
        ) ??
        fallback
    )
  })
  const setCheck = (index: number, next: ReadonlySet<string> | undefined): void =>
    onChecksChange(index, () => next)
  // The line's pick again keeps it and folds the line, as a new pick does.
  // Refused, the words stay on the line, saying why.
  const hold = (index: number, words: string): void => {
    const over = steps.pick(index, words)
    if (over) {
      toast.error(botItemHeldAnswersLimitNotice(t, over))
      return
    }
    onDropLine(index)
    moveFocus.current = true
  }
  // Keep the shown line's uncommitted picks/words before reopening another line, without auto-posting.
  const holdShown = (): boolean => {
    if (shown === undefined) {
      return false
    }
    if (!shownWords) {
      if (shown === reopened && shownMulti && picks[shown]) {
        setCheck(shown, undefined)
        steps.pick(shown, '', true)
        return true
      }
      return false
    }
    onDropLine(shown)
    if (botItemHeldAnswerIsReply(picks[shown], shownWords)) {
      return false
    }
    steps.pick(shown, shownWords, true)
    return true
  }
  const change = (index: number, pick: BotItemHeldAnswer): void => {
    const decision = shape.decisions[index]!
    const shownPick = botItemShownAnswer(pick)
    const reply = decision.replies.some((r) => botItemHeldAnswerIsReply(pick, r.label))
    // Typed words with images, files or skills go back into the box, which keeps them all.
    // So does any answer to a question without replies, whose answer field is the box.
    if (
      decision.replies.length === 0 ||
      (!reply && (pick.images.length > 0 || shownPick.files.length > 0 || pick.skills.length > 0))
    ) {
      // The shown edits are held first; the box takes the answer once that shows, as two writes race.
      if (holdShown()) {
        pendingRestore.current = { index, pick }
      } else {
        ownWords(index, pick)
      }
      return
    }
    holdShown()
    if (decision.multi) {
      setCheck(index, botItemSplitMultiAnswer(decision.replies, pick.words).labels)
    }
    // Words edited after an earlier Change are newer than the pick: they stay.
    const seed = botItemOtherSeed(decision, pick)
    if (!drafts[index] && seed) {
      onDraftChange(index, seed)
    }
    steps.reopen(index)
    moveFocus.current = true
  }
  const send = (): void => {
    if (sendDisabled) {
      return
    }
    const override =
      shown !== undefined && (shownWords || (shown === reopened && shownMulti))
        ? { index: shown, words: shownWords || null }
        : undefined
    const outcome = steps.send(override)
    if (typeof outcome === 'object') {
      toast.error(botItemHeldAnswersLimitNotice(t, outcome))
    } else if (outcome === 'sent' && shown !== undefined) {
      onDropLine(shown)
    }
  }
  const ownWords = (index: number, words: BotItemHeldAnswer | string): void => {
    // Your words for this line, in the box: they take over its pick, and Enter answers it. A held
    // answer stays held until the box's draft is saved, so a reload can't lose it.
    if (typeof words !== 'string') {
      if (actions.restore(words)) {
        steps.bind(index)
      }
      return
    }
    steps.bind(index)
    actions.edit(words)
  }
  const runAfterHold = useEffectEvent(() => {
    const restore = pendingRestore.current
    pendingRestore.current = null
    if (restore) {
      ownWords(restore.index, restore.pick)
    }
  })
  useEffect(() => {
    if (pendingRestore.current) {
      runAfterHold()
    }
  }, [steps])
  const total = shape.decisions.length
  const hasHeld = (index: number): boolean =>
    Boolean(picks[index]) && (index !== reopened || !shape.decisions[index]!.multi)
  const count = shape.decisions.filter(
    (_, index) => hasHeld(index) || answered[index] || (index === shown && Boolean(shownWords))
  ).length
  const canSend = Boolean(shownWords) || lines.some(hasHeld)
  const previousIndex = previousReopenableQuestionIndex(shown, lines, picks, skipped)
  const skip = (index: number, on: boolean): void => {
    // A reopened pick skipped goes, so Send doesn't post it.
    if (on && picks[index]) {
      steps.pick(index, '')
    }
    steps.skip?.(index, on)
    moveFocus.current = true
  }
  const openLine = (index: number): void => {
    const pick = picks[index]
    if (pick) {
      change(index, pick)
    } else if (skipped.includes(index)) {
      // The shown line's uncommitted words are held first, as Change does.
      holdShown()
      skip(index, false)
    }
  }
  const onStepKeyDown = (event: React.KeyboardEvent<HTMLElement>): void => {
    if (
      previousIndex !== null &&
      !sending &&
      isBotItemStepBackKeyEvent(event, rows.current, backButton.current)
    ) {
      event.preventDefault()
      openLine(previousIndex)
    }
  }
  return (
    <>
      {shape.decisions.map((decision, index) => {
        const open = lines.includes(index)
        const pick = open ? picks[index] : null
        const words = pick ?? answered[index]
        if (open && skipped.includes(index)) {
          return (
            <BotItemFoldedLine
              key={decision.question}
              question={decision.question}
              skipped
              onOpen={() => openLine(index)}
            />
          )
        }
        if (index === shown || (open && !pick)) {
          return null
        }
        return (
          // A decision's question is unique within its ask.
          <div key={decision.question}>
            {words ? (
              <BotItemFoldedLine
                question={decision.question}
                answer={words}
                onOpen={pick ? () => change(index, pick) : undefined}
              />
            ) : (
              // Answered by a comment that named no line: the comment shows as itself.
              <p className="py-1 text-[13px] leading-[19px] text-muted-foreground">
                {botItemQuestionLine(decision.question)}
              </p>
            )}
          </div>
        )
      })}
      {shown !== undefined && shownDecision ? (
        <div className="mt-1.5" onKeyDown={onStepKeyDown}>
          <div className={cn(BOT_ITEM_OPEN_QUESTION_TEXT, 'flex items-start gap-2')}>
            <BotItemMarkdown text={shownDecision.question} className="min-w-0 flex-1" />
            {steps.skip ? (
              <button
                type="button"
                aria-label={t('bots.items.ask.skipQuestion', 'Skip this question')}
                className="-mr-1 shrink-0 rounded-sm px-1 text-xs font-normal leading-5 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
                onClick={() => skip(shown, true)}
              >
                {t('bots.items.ask.skip', 'Skip')}
              </button>
            ) : null}
          </div>
          <BotItemQuickReplyRows
            key={shown}
            rowsRef={rows}
            question={shownDecision.question}
            quickReplies={shownDecision.replies}
            multi={shownMulti}
            multiAction={hasOtherOpen ? 'next' : 'none'}
            checked={shownMulti ? shownChecked : undefined}
            onCheckedChange={(update) =>
              onChecksChange(shown, (previous) => {
                // A reopened pick keeps none checked; an unpicked line with none checked has no draft.
                const next = update(checkedOf(previous, shown))
                return next.size > 0 || picks[shown] ? next : undefined
              })
            }
            onPick={(reply, edit) =>
              edit ? ownWords(shown, reply.label) : hold(shown, reply.label)
            }
            onOther={(words) => hold(shown, words)}
            onAnswerInBox={(words) => {
              steps.bind(shown)
              onDropLine(shown)
              actions.type(words)
            }}
            current={picks[shown]?.words}
            other={drafts[shown] ?? ''}
            onOtherChange={(words) => onDraftChange(shown, words)}
          />
        </div>
      ) : null}
      <BotItemQuestionStepFooter
        count={count}
        total={total}
        skippedCount={skipped.length}
        sending={sending}
        sendDisabled={sendDisabled}
        canSend={canSend}
        showBack={previousIndex !== null}
        backButton={backButton}
        sendButton={sendButton}
        onBack={() => {
          if (previousIndex !== null) {
            openLine(previousIndex)
          }
        }}
        onBackKeyDown={onStepKeyDown}
        onSend={send}
      />
    </>
  )
}
