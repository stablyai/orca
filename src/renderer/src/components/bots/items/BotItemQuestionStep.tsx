// The waiting ask of several questions, as steps: each answered or picked line folds to one muted row
// ("✓ Label: answer", Change on a pick), and only the first open line shows, bold over its reply rows.
// The answer that fills the last open line posts them all as one comment; Send posts a partial set,
// lines left open, or skipped (Skip; undone from their folded row), as no answer. A line answered, or
// sent and on its way, folds the same and stays. The comment box below still types: its Enter holds
// the words, with their images, files and skills, as the answer of the line its "Replying to" names,
// like a pick.
import { LoaderCircle } from 'lucide-react'
import { toast } from 'sonner'
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  botItemPicksText,
  botItemQuestionLine,
  botItemSplitMultiAnswer,
  type BotItemQuestionShape
} from '../../../../../shared/bots/bot-item-ask'
import {
  botItemHeldAnswerIsReply,
  type BotItemHeldAnswer
} from '../../../../../shared/bots/bot-item-held-answers'
import { BOT_ITEM_LIMITS } from '../../../../../shared/bots/bot-items'
import { botItemHeldAnswersLimitNotice } from './bot-item-held-answers'
import { BotItemMarkdown } from './BotItemMarkdown'
import { BotItemFoldedLine, botItemShownAnswer } from './BotItemFoldedAnswer'
import {
  BOT_ITEM_OPEN_QUESTION_BLOCK,
  BOT_ITEM_OPEN_QUESTION_TEXT,
  BotItemQuickReplyRows
} from './BotItemQuickReplyRows'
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
  const line = 'block w-full text-left text-[13px] leading-[19px] text-muted-foreground'
  const lead = `${botItemQuestionLine(question)} → `
  const answerClass = 'text-foreground/72 [overflow-wrap:anywhere]'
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

function focusInView(node: HTMLElement | null | undefined): void {
  if (node) {
    node.focus({ preventScroll: true })
    node.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
}

const EMPTY_CHECKS: ReadonlySet<string> = new Set()

export function BotItemQuestionStep({
  shape,
  answered,
  steps,
  actions
}: {
  shape: BotItemQuestionShape
  /** Per line, the words a posted comment, or a send on its way, answered it with. */
  answered: readonly (string | null)[]
  steps: BotItemQuestionSteps
  actions: BotItemQuickReplyActions
}): React.JSX.Element {
  const t = useTranslate()
  const rows = useRef<HTMLDivElement | null>(null)
  const sendButton = useRef<HTMLButtonElement | null>(null)
  const noteId = useId()
  // After a pick, focus moves on: to the next open line's first control, else to Send.
  const moveFocus = useRef(false)
  // Per line, words typed in Other… and not held yet: kept while another line shows.
  const [drafts, setDrafts] = useState<Readonly<Record<number, string>>>({})
  // Per line, checked rows on a pick-several question before Next or Send commits them.
  const [checks, setChecks] = useState<Readonly<Record<number, ReadonlySet<string> | undefined>>>(
    {}
  )
  // A held answer to put back in the box once the shown line's uncommitted edits are held.
  const pendingRestore = useRef<{ index: number; pick: BotItemHeldAnswer } | null>(null)
  // A picked line reopened by Change (the steps keep it); its pick, or a new one, folds it again.
  const { picks, lines, sending, reopened, skipped } = steps
  const waits = (index: number): boolean => !picks[index] && !skipped.includes(index)
  const shown = reopened !== null && lines.includes(reopened) ? reopened : lines.find(waits)
  const shownDecision = shown === undefined ? undefined : shape.decisions[shown]
  const draft = shown === undefined ? '' : (drafts[shown] ?? '').trim()
  const shownMulti = shownDecision?.multi === true
  const checkedOf = (
    map: Readonly<Record<number, ReadonlySet<string> | undefined>>,
    index: number
  ): ReadonlySet<string> =>
    map[index] ??
    botItemSplitMultiAnswer(shape.decisions[index]!.replies, picks[index]?.words ?? '').labels
  const shownChecked = shown !== undefined && shownMulti ? checkedOf(checks, shown) : EMPTY_CHECKS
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
    // A reopened single-pick focuses its pick so Enter keeps it; multi-pick focuses its first control
    // so Enter does not accidentally uncheck a restored row.
    focusInView(
      (!shownMulti ? rows.current?.querySelector<HTMLElement>('[aria-pressed="true"]') : null) ??
        (reopened === null || shownMulti
          ? null
          : rows.current?.querySelector<HTMLElement>('textarea')) ??
        rows.current?.querySelector<HTMLElement>('button, textarea') ??
        sendButton.current
    )
  })
  const setDraft = (index: number, words: string): void =>
    setDrafts((previous) => ({ ...previous, [index]: words }))
  const setCheck = (index: number, next: ReadonlySet<string> | undefined): void =>
    setChecks((previous) => ({ ...previous, [index]: next }))
  // The line's pick again keeps it and folds the line, as a new pick does.
  // Refused, the words stay on the line, saying why.
  const hold = (index: number, words: string): void => {
    const over = steps.pick(index, words)
    if (over) {
      toast.error(botItemHeldAnswersLimitNotice(t, over))
      return
    }
    setDraft(index, '')
    setCheck(index, undefined)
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
    setDraft(shown, '')
    setCheck(shown, undefined)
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
      const restored = botItemSplitMultiAnswer(decision.replies, pick.words)
      setCheck(index, restored.labels)
      setDraft(index, restored.other)
    } else if (!reply) {
      setDraft(index, pick.words)
    }
    steps.reopen(index)
    moveFocus.current = true
  }
  const send = (): void => {
    const override =
      shown !== undefined && (shownWords || (shown === reopened && shownMulti))
        ? { index: shown, words: shownWords || null }
        : undefined
    const outcome = steps.send(override)
    if (typeof outcome === 'object') {
      toast.error(botItemHeldAnswersLimitNotice(t, outcome))
    } else if (outcome === 'sent' && shown !== undefined) {
      setDraft(shown, '')
      setCheck(shown, undefined)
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
  const skip = (index: number, on: boolean): void => {
    // A reopened pick skipped goes, so Send doesn't post it.
    if (on && picks[index]) {
      steps.pick(index, '')
    }
    steps.skip?.(index, on)
    moveFocus.current = true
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
              onOpen={() => {
                // The shown line's uncommitted words are held first, as Change does.
                holdShown()
                skip(index, false)
              }}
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
        <div className="mt-1.5">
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
          <div className={BOT_ITEM_OPEN_QUESTION_BLOCK}>
            <BotItemQuickReplyRows
              key={shown}
              rowsRef={rows}
              question={shownDecision.question}
              quickReplies={shownDecision.replies}
              multi={shownMulti}
              multiAction={hasOtherOpen ? 'next' : 'none'}
              checked={shownMulti ? shownChecked : undefined}
              onCheckedChange={(update) =>
                setChecks((previous) => ({
                  ...previous,
                  [shown]: update(checkedOf(previous, shown))
                }))
              }
              onPick={(reply, edit) =>
                edit ? ownWords(shown, reply.label) : hold(shown, reply.label)
              }
              onOther={(words) => hold(shown, words)}
              onAnswerInBox={(words) => {
                steps.bind(shown)
                setDraft(shown, '')
                setCheck(shown, undefined)
                actions.type(words)
              }}
              current={picks[shown]?.words}
              other={drafts[shown] ?? ''}
              onOtherChange={(words) => setDraft(shown, words)}
            />
          </div>
        </div>
      ) : null}
      <div className="mt-3 space-y-2">
        <Label htmlFor={noteId} variant="settings">
          {t('bots.items.ask.note', 'Note for all answers')}
        </Label>
        <Textarea
          id={noteId}
          rows={2}
          className="min-h-0 resize-y"
          maxLength={BOT_ITEM_LIMITS.text}
          value={steps.note.value}
          onChange={(event) => steps.note.onChange(event.target.value)}
          disabled={sending}
        />
      </div>
      <div className="mt-2 flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {skipped.length > 0
            ? t('bots.items.ask.answeredSkippedCount', '{{count}} answered, {{skipped}} skipped', {
                count,
                skipped: skipped.length
              })
            : t('bots.items.ask.answeredCount', '{{count}} of {{total}} answered', {
                count,
                total
              })}
        </span>
        <Button
          ref={sendButton}
          type="button"
          size="sm"
          className="shrink-0"
          disabled={sending || !canSend}
          aria-busy={sending || undefined}
          onClick={send}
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
    </>
  )
}
