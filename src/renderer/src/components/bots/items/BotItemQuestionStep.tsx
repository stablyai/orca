// The waiting ask of several questions, as steps: each answered or picked line folds to one muted row
// ("✓ Label: answer", Change on a pick), and only the first open line shows, bold over its reply rows.
// The answer that fills the last open line posts them all as one comment; Send posts a partial set,
// lines left open as no answer. A line answered, or sent and on its way, folds the same and stays. The
// comment box below is the ask's one text field: its Enter holds the words, with their images, files
// and skills, as the answer of the line its "Replying to" names, like a pick. A pick-several line
// keeps its checked rows until Next, Send or a move to another line holds them.
import { LoaderCircle } from 'lucide-react'
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  botItemPicksText,
  botItemQuestionLine,
  botItemSplitMultiAnswer,
  type BotItemQuestionShape
} from '../../../../../shared/bots/bot-item-ask'
import {
  botItemHeldAnswer,
  botItemHeldAnswerIsReply,
  type BotItemHeldAnswer
} from '../../../../../shared/bots/bot-item-held-answers'
import { BotItemMarkdown } from './BotItemMarkdown'
import { BotItemFoldedLine } from './BotItemFoldedAnswer'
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
  // After a pick, focus moves on: to the next open line's first control, else to Send.
  const moveFocus = useRef(false)
  // Per line, checked rows on a pick-several question before Next or Send commits them.
  const [checks, setChecks] = useState<Readonly<Record<number, ReadonlySet<string> | undefined>>>(
    {}
  )
  // A held answer to put back in the box once the shown line's checked rows are held.
  const pendingRestore = useRef<{ index: number; pick: BotItemHeldAnswer } | null>(null)
  // A picked line reopened by Change (the steps keep it); its pick, or a new one, folds it again.
  const { picks, lines, sending, reopened } = steps
  const shown =
    reopened !== null && lines.includes(reopened) ? reopened : lines.find((index) => !picks[index])
  const shownDecision = shown === undefined ? undefined : shape.decisions[shown]
  const shownMulti = shownDecision?.multi === true
  const heldSplit = (index: number): { labels: Set<string>; other: string } =>
    botItemSplitMultiAnswer(shape.decisions[index]!.replies, picks[index]?.words ?? '')
  const checkedOf = (
    map: Readonly<Record<number, ReadonlySet<string> | undefined>>,
    index: number
  ): ReadonlySet<string> => map[index] ?? heldSplit(index).labels
  const shownChecked = shown !== undefined && shownMulti ? checkedOf(checks, shown) : EMPTY_CHECKS
  // A pick-several line's answer as checked now; words of its held answer past its rows stay on.
  const shownWords =
    shown !== undefined && shownDecision && shownMulti
      ? botItemPicksText(shownDecision.replies, shownChecked, heldSplit(shown).other)
      : ''
  const hasOtherOpen =
    shown !== undefined && lines.some((index) => index !== shown && !picks[index])
  useLayoutEffect(() => {
    if (!moveFocus.current) {
      return
    }
    moveFocus.current = false
    // A reopened single-pick line focuses its pick, so Enter keeps it; a pick-several line its first
    // row, so Enter doesn't uncheck a restored row; else the line's first row.
    focusInView(
      (!shownMulti ? rows.current?.querySelector<HTMLElement>('[aria-pressed="true"]') : null) ??
        rows.current?.querySelector<HTMLElement>('button') ??
        sendButton.current
    )
  })
  const setCheck = (index: number, next: ReadonlySet<string> | undefined): void =>
    setChecks((previous) => ({ ...previous, [index]: next }))
  /** The shown pick-several line's answer with updated words, keeping held images and skills. */
  const shownAnswer = (words: string): string | BotItemHeldAnswer | null => {
    const pick = shown !== undefined ? picks[shown] : null
    if (pick && (pick.images.length > 0 || pick.skills.length > 0)) {
      const next = botItemHeldAnswer(words, pick.images, pick.skills)
      return next.words ? next : pick
    }
    return words || null
  }
  const shownNext = shown !== undefined && shownMulti ? shownAnswer(shownWords) : null
  // The line's pick again keeps it and folds the line, as a new pick does.
  const hold = (index: number, words: string | BotItemHeldAnswer): void => {
    steps.pick(index, words)
    setCheck(index, undefined)
    moveFocus.current = true
  }
  /** The shown pick-several line's checked rows, held (never posted) before another line shows. True
   *  when a hold was made, which shows in the picks on the next render. */
  const holdShown = (): boolean => {
    if (shown === undefined || !shownMulti || checks[shown] === undefined) {
      return false
    }
    setCheck(shown, undefined)
    const next = shownAnswer(shownWords)
    if (!next) {
      if (shown === reopened && picks[shown]) {
        steps.pick(shown, '', true)
        return true
      }
      return false
    }
    if (
      typeof next === 'string'
        ? botItemHeldAnswerIsReply(picks[shown], next)
        : picks[shown]?.words === next.words
    ) {
      return false
    }
    steps.pick(shown, next, true)
    return true
  }
  /** The line's held answer when it is your own words, not one of its replies (or, on a pick-several
   *  line, not only its checked rows). */
  const ownAnswer = (index: number): BotItemHeldAnswer | null => {
    const pick = picks[index]
    const decision = shape.decisions[index]!
    if (!pick || decision.replies.some((r) => botItemHeldAnswerIsReply(pick, r.label))) {
      return null
    }
    if (
      decision.multi &&
      !heldSplit(index).other &&
      pick.images.length === 0 &&
      pick.skills.length === 0
    ) {
      return null
    }
    return pick
  }
  const change = (index: number): void => {
    const own = ownAnswer(index)
    // Your own words go back into the box, their images, files and skills too: the box is the ask's
    // one text field. Words already there keep their own line, so the line reopens with its answer
    // kept, which Type your answer… puts back once the box is free.
    if (own && steps.boxEmpty) {
      // The shown line's checked rows are held first; the box takes the answer once that shows, as
      // two writes in one click would race.
      if (holdShown()) {
        pendingRestore.current = { index, pick: own }
      } else {
        ownWords(index, own)
      }
      return
    }
    holdShown()
    // A pick-several line's checks come back from its held answer.
    setCheck(index, undefined)
    steps.reopen(index)
    moveFocus.current = true
  }
  const send = (): void => {
    const override =
      shown !== undefined && shownMulti && checks[shown] !== undefined
        ? { index: shown, words: shownNext }
        : undefined
    if (steps.send(override) === 'sent' && shown !== undefined) {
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
    (_, index) => hasHeld(index) || answered[index] || (index === shown && Boolean(shownNext))
  ).length
  const canSend = Boolean(shownNext) || lines.some(hasHeld)
  return (
    <>
      {shape.decisions.map((decision, index) => {
        const open = lines.includes(index)
        const pick = open ? picks[index] : null
        const words = pick ?? answered[index]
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
                onOpen={pick ? () => change(index) : undefined}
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
        <div className={cn('mt-1.5', BOT_ITEM_OPEN_QUESTION_BLOCK)}>
          <div className={BOT_ITEM_OPEN_QUESTION_TEXT}>
            <BotItemMarkdown text={shownDecision.question} />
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
              setChecks((previous) => ({
                ...previous,
                [shown]: update(checkedOf(previous, shown))
              }))
            }
            onSendChecked={() => {
              const next = checks[shown] === undefined && picks[shown] ? picks[shown] : shownNext
              if (next) {
                hold(shown, next)
              }
            }}
            onPick={(reply, edit) =>
              edit
                ? steps.boxEmpty
                  ? ownWords(shown, reply.label)
                  : actions.type()
                : hold(shown, reply.label)
            }
            onAnswerInBox={(checked) => {
              // A reopened line's own words go back into an empty box, to change them. While the box
              // holds another line's words, both stay put and the box just takes focus.
              const own = ownAnswer(shown)
              const otherLineInBox = steps.draftingLine !== null && steps.draftingLine !== shown
              if (own && steps.boxEmpty) {
                const next =
                  shownMulti &&
                  (checks[shown] !== undefined ||
                    checked !== botItemPicksText(shownDecision.replies, shownChecked))
                    ? {
                        ...own,
                        words: [checked, heldSplit(shown).other].filter(Boolean).join(', ')
                      }
                    : own
                setCheck(shown, undefined)
                ownWords(shown, next)
                return
              }
              if (own || otherLineInBox) {
                actions.type()
                return
              }
              // Checked rows go along into the box, to add to.
              steps.bind(shown)
              setCheck(shown, undefined)
              actions.type(checked || undefined)
            }}
            current={picks[shown]?.words}
          />
        </div>
      ) : null}
      <div className="mt-2 flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {t('bots.items.ask.answeredCount', '{{count}} of {{total}} answered', { count, total })}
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
