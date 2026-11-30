// The waiting ask of several questions, as steps: each answered or picked line folds to one muted row
// ("✓ Label: answer", Change on a pick), and only the first open line shows, bold over its reply rows.
// The answer that fills the last open line posts them all as one comment; Send posts a partial set,
// lines left open as no answer. A line answered, or sent and on its way, folds the same and stays. The
// comment box below is the ask's one text field: its Enter holds the words, with their images, files
// and skills, as the answer of the line its "Replying to" names, like a pick.
import { LoaderCircle } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  botItemQuestionLine,
  type BotItemQuestionShape
} from '../../../../../shared/bots/bot-item-ask'
import {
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
  // A picked line reopened by Change (the steps keep it); its pick, or a new one, folds it again.
  const { picks, lines, sending, reopened } = steps
  const shown =
    reopened !== null && lines.includes(reopened) ? reopened : lines.find((index) => !picks[index])
  useLayoutEffect(() => {
    if (!moveFocus.current) {
      return
    }
    moveFocus.current = false
    // A reopened line's own pick first, so Enter keeps it; else the line's first row.
    focusInView(
      rows.current?.querySelector<HTMLElement>('[aria-pressed="true"]') ??
        rows.current?.querySelector<HTMLElement>('button') ??
        sendButton.current
    )
  })
  // The line's pick again keeps it and folds the line, as a new pick does.
  const hold = (index: number, words: string): void => {
    steps.pick(index, words)
    moveFocus.current = true
  }
  /** The line's held answer when it is your own words, not one of its replies. */
  const ownAnswer = (index: number): BotItemHeldAnswer | null => {
    const pick = picks[index]
    return pick &&
      !shape.decisions[index]!.replies.some((r) => botItemHeldAnswerIsReply(pick, r.label))
      ? pick
      : null
  }
  const change = (index: number): void => {
    const own = ownAnswer(index)
    // Your own words go back into the box, their images, files and skills too: the box is the ask's
    // one text field. Words already there keep their own line, so the line reopens with its answer
    // kept, which Type your answer… puts back once the box is free.
    if (own && steps.boxEmpty) {
      ownWords(index, own)
      return
    }
    steps.reopen(index)
    moveFocus.current = true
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
  const total = shape.decisions.length
  const count = shape.decisions.filter((_, index) => picks[index] || answered[index]).length
  const picked = picks.filter(Boolean).length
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
      {shown !== undefined ? (
        <div className={cn('mt-1.5', BOT_ITEM_OPEN_QUESTION_BLOCK)}>
          <div className={BOT_ITEM_OPEN_QUESTION_TEXT}>
            <BotItemMarkdown text={shape.decisions[shown]!.question} />
          </div>
          <BotItemQuickReplyRows
            key={shown}
            rowsRef={rows}
            question={shape.decisions[shown]!.question}
            quickReplies={shape.decisions[shown]!.replies}
            onPick={(reply, edit) =>
              edit ? ownWords(shown, reply.label) : hold(shown, reply.label)
            }
            onAnswerInBox={() => {
              // A reopened line's own words go back into an empty box, to change them. While the box
              // holds another line's words, both stay put and the box just takes focus.
              const own = ownAnswer(shown)
              if (own && steps.boxEmpty) {
                ownWords(shown, own)
                return
              }
              if (!own) {
                steps.bind(shown)
              }
              actions.type()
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
          disabled={!sending && picked === 0}
          aria-busy={sending || undefined}
          onClick={() => steps.send()}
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
