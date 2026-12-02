// The waiting ask of several questions, as steps: each answered or picked line folds to one muted row
// ("✓ Label: answer", Change on a pick), and only the first open line shows, bold over its reply rows.
// The answer that fills the last open line posts them all as one comment; Send posts a partial set,
// lines left open as no answer. A line answered, or sent and on its way, folds the same and stays. The
// comment box below is the ask's one text field: its Enter holds the words, with their images, files
// and skills, as the answer of the line its "Replying to" names, like a pick. A pick-several line
// keeps its checked rows here, beside the box, until Next, Send, the box's Enter or a move to
// another line takes them.
import { LoaderCircle } from 'lucide-react'
import { toast } from 'sonner'
import { useEffect, useEffectEvent, useLayoutEffect, useRef } from 'react'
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
import {
  botItemJoinMulti,
  botItemSameHeldAnswer,
  botItemSplitHeldMulti,
  useBotItemLineChecks
} from './bot-item-line-checks'
import { botItemHeldAnswersLimitNotice } from './bot-item-held-answers'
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
  // Checked rows of pick-several lines, beside the box (whose Enter answers with them), by line id.
  const ownChecks = useBotItemLineChecks()
  const lineChecks = actions.checks ?? ownChecks
  const idOf = (index: number): string => `${steps.askId}:${index}`
  // A held answer to put back in the box once the shown line's checked rows are held.
  const pendingRestore = useRef<{ index: number; pick: BotItemHeldAnswer } | null>(null)
  // A picked line reopened by Change (the steps keep it); its pick, or a new one, folds it again.
  const { picks, lines, sending, reopened, boxEmpty, draftingLine } = steps
  const shown =
    reopened !== null && lines.includes(reopened) ? reopened : lines.find((index) => !picks[index])
  const shownDecision = shown === undefined ? undefined : shape.decisions[shown]
  const shownMulti = shownDecision?.multi === true
  const split = (index: number) => botItemSplitHeldMulti(shape.decisions[index]!, picks[index])
  const checkedOf = (index: number): ReadonlySet<string> =>
    lineChecks.of(idOf(index)) ?? split(index).labels
  /** A pick-several line's answer as checked here, with its held words, images and skills kept. */
  const multiAnswerOf = (index: number): BotItemHeldAnswer | null =>
    botItemJoinMulti(shape.decisions[index]!, checkedOf(index), split(index).rest)
  const shownChecked = shown !== undefined && shownMulti ? checkedOf(shown) : EMPTY_CHECKS
  const shownNext = shown !== undefined && shownMulti ? multiAnswerOf(shown) : null
  const shownChanged = shown !== undefined && lineChecks.of(idOf(shown)) !== undefined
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
  // The line's pick again keeps it and folds the line, as a new pick does. Refused (the answers
  // would pass one comment's limit), its rows stay checked, saying why.
  const hold = (index: number, answer: string | BotItemHeldAnswer): void => {
    const over = steps.pick(index, answer)
    if (over) {
      toast.error(botItemHeldAnswersLimitNotice(t, over))
      return
    }
    lineChecks.set(idOf(index), undefined)
    moveFocus.current = true
  }
  /** The shown pick-several line's checked rows, held (never posted) before another line shows. True
   *  when a hold was made, which shows in the picks on the next render. The line the box answers
   *  keeps its rows beside the box instead, for its Enter. */
  const holdShown = (): boolean => {
    if (shown === undefined || !shownMulti || !shownChanged || shown === draftingLine) {
      return false
    }
    lineChecks.set(idOf(shown), undefined)
    if (!shownNext) {
      if (shown === reopened && picks[shown]) {
        steps.pick(shown, '', true)
        return true
      }
      return false
    }
    if (botItemSameHeldAnswer(picks[shown], shownNext)) {
      return false
    }
    steps.pick(shown, shownNext, true)
    return true
  }
  /** The line's held answer when it is your own words, not one of its replies (or, on a pick-several
   *  line, more than its checked rows). */
  const ownAnswer = (index: number): BotItemHeldAnswer | null => {
    const pick = picks[index]
    const decision = shape.decisions[index]!
    if (!pick || decision.replies.some((r) => botItemHeldAnswerIsReply(pick, r.label))) {
      return null
    }
    if (!decision.multi) {
      return pick
    }
    const { rest } = split(index)
    return rest.words || rest.images.length > 0 || rest.skills.length > 0 ? pick : null
  }
  const ownWords = (index: number, words: BotItemHeldAnswer | string): void => {
    // Your words for this line, in the box: they take over its pick, and Enter answers it. A held
    // answer stays held until the box's draft is saved, so a reload can't lose it. A pick-several
    // line's rows stay checked here; only the rest goes in the box.
    if (typeof words !== 'string') {
      const back = shape.decisions[index]!.multi ? split(index).rest : words
      if (actions.restore({ words: back.words, images: back.images, skills: back.skills })) {
        steps.bind(index)
      } else {
        // Not saved: the words may be in the box for now only, so the box names this line, never
        // the next open one, and the held copy stays for a reload.
        steps.reopen(index)
      }
      return
    }
    steps.bind(index)
    actions.edit(words)
  }
  const change = (index: number): void => {
    const own = ownAnswer(index)
    // Your own words go back into the box, their images, files and skills too: the box is the ask's
    // one text field. Words already there keep their own line, so the line reopens with its answer
    // kept, which Type your answer… puts back once the box is free.
    if (own && boxEmpty) {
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
    lineChecks.set(idOf(index), undefined)
    steps.reopen(index)
    moveFocus.current = true
  }
  const send = (): void => {
    const outcome = steps.send(
      shown !== undefined && shownChanged && shownMulti
        ? { index: shown, words: shownNext }
        : undefined
    )
    if (typeof outcome === 'object') {
      toast.error(botItemHeldAnswersLimitNotice(t, outcome))
    }
  }
  /** Type your answer…, or its key: answer this line in the box. */
  const answerInBox = (): void => {
    if (shown === undefined) {
      return
    }
    // Another line's words in the box keep their line, and a comment of its own stays one: the box
    // just takes focus.
    if (steps.boxPlain || (draftingLine !== null && draftingLine !== shown)) {
      actions.focus()
      return
    }
    const own = ownAnswer(shown)
    if (own) {
      // A reopened line's own words go back into an empty box; with words already there, both stay.
      if (boxEmpty) {
        ownWords(shown, own)
      } else {
        actions.focus()
      }
      return
    }
    // The box answers this line (a draft naming none is taken up); checked rows stay checked here.
    steps.bind(shown)
    actions.type()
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
              lineChecks.set(idOf(shown), (previous) => update(previous ?? checkedOf(shown)))
            }
            canSubmit={Boolean(shownNext)}
            onSendChecked={() => {
              if (shownNext) {
                hold(shown, shownNext)
              }
            }}
            onPick={(reply, edit) =>
              edit
                ? boxEmpty
                  ? ownWords(shown, reply.label)
                  : actions.focus()
                : hold(shown, reply.label)
            }
            onAnswerInBox={answerInBox}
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
