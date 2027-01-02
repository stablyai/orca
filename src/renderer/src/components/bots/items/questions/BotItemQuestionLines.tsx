// A Needs you comment's question footer: under the body, each question line (`--ask`) with its quick
// replies. While the item waits on it, the open line reads bold over its reply rows (BotItemQuickReplyRows).
// One question: a quick reply posts its words as the owner's comment, and Alt- or Shift-click puts them
// in the comment box to add to first; Other… sends typed words. Several: every line at once
// (BotItemQuestionStep), picks held until Send. Answered, a line reads "Question → answer", muted,
// and the answer's own card is not drawn again.
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  botItemPicksText,
  botItemQuickReplyText,
  type BotItemQuestionShape
} from '../../../../../../shared/bots/items/bot-item-ask'
import {
  botItemAnswer,
  botItemUnsentAnswers
} from '../../../../../../shared/bots/items/bot-item-answer-lines'
import {
  botItemHeldAnswer,
  botItemHeldAnswersComment
} from '../../../../../../shared/bots/items/bot-item-held-answers'
import {
  botItemShownAskEnd,
  type BotItemAskEnd
} from '../../../../../../shared/bots/items/bot-item-question-answers'
import type { BotItemEvent } from '../../../../../../shared/bots/items/bot-items'
import { BotItemMarkdown } from '../BotItemMarkdown'
import { BotItemAnswerLine, BotItemQuestionStep } from './BotItemQuestionStep'
import { BOT_ITEM_OPEN_QUESTION_TEXT, BotItemQuickReplyRows } from './BotItemQuickReplyRows'
import { BotItemHeldAnswerAttachments, botItemShownAnswer } from './BotItemFoldedAnswer'
import { botItemHeldAnswersLimitNotice, useBotItemHeldAnswers } from './bot-item-held-answers'
import { botItemLineDraftEdit, useBotItemLineDrafts } from './bot-item-other-drafts'
import { useBotItemOffline } from '../bot-item-offline-context'
import type { BotItemQuickReplyActions } from './use-bot-item-question-steps'

const NO_ANSWERS: readonly (BotItemEvent | null)[] = []
const NO_CHECKS: ReadonlySet<string> = new Set()
const NO_HELD_SCOPE = 'bot-item-answers:none'
// Without actions no line takes or shows Other… words.
const NO_DRAFTS_SCOPE = 'bot-item-other:none'

export function BotItemQuestionLines({
  shape,
  alongsideContext,
  askId,
  heldScope,
  boxScope,
  waiting,
  answers = NO_ANSWERS,
  byOrder,
  ended = null,
  onShowLive,
  actions
}: {
  shape: BotItemQuestionShape
  alongsideContext?: boolean
  /** The ask's event id. */
  askId: string
  /** Where this ask's held answers live on this device, for an ask of several questions. */
  heldScope?: string
  /** The item's comment box draft scope, so held answers retain and release staged files. */
  boxScope?: string
  /** The item waits on this question now. */
  waiting: boolean
  /** Per line, the owner comment that answered it. */
  answers?: readonly (BotItemEvent | null)[]
  /** Per line, answered only by a comment naming no line: that comment shows as itself. */
  byOrder?: readonly boolean[]
  /** Why its open lines take no answer: a later ask replaced them, or the owner skipped them. */
  ended?: BotItemAskEnd | null
  /** Replaced: shows the ask that waits now. */
  onShowLive?: () => void
  /** While it waits, what its quick replies do; absent where the item takes no comment. */
  actions?: BotItemQuickReplyActions
}): React.JSX.Element {
  const t = useTranslate()
  const offline = useBotItemOffline()
  const sendDisabled = Boolean(actions?.sendDisabled || offline)
  const steps = actions?.steps?.askId === askId ? actions.steps : null
  const several = shape.decisions.length > 1
  // Answers held for an ask the agent no longer waits on (it asked again): its draft, until sent.
  const stored = useBotItemHeldAnswers(
    heldScope ?? NO_HELD_SCOPE,
    shape,
    heldScope ? boxScope : undefined
  )
  // Its Other… words and checked options not sent yet: the draft store keeps them past a remount.
  const typed = useBotItemLineDrafts(
    actions ? actions.otherDraftsScope(askId) : NO_DRAFTS_SCOPE,
    shape
  )
  // Its sends on their way: shown on their lines until the host's read has them.
  const sent = actions?.sent?.get(askId) ?? null
  const lines = shape.decisions.map((_, index) => {
    // A line being stepped shows its held answer; with several questions, a comment that named no
    // line shows as itself, not as the line's answer.
    const answer =
      steps?.lines.includes(index) || (several && byOrder?.[index]) ? null : answers[index]
    if (answer) {
      const read = botItemAnswer(shape, index, answer.data)
      return read && { words: read.words, markdown: !read.picked }
    }
    const words = sent?.[index]
    return words ? { words, markdown: false } : null
  })
  const answered = lines.map((line) => line?.words ?? null)
  const sendQuick = (text: string): boolean => {
    if (sendDisabled) {
      return false
    }
    const over = actions?.send(text)
    if (over) {
      toast.error(botItemHeldAnswersLimitNotice(t, over))
      return false
    }
    return true
  }
  const spacing = shape.body.trim() ? 'mt-4' : undefined
  if (waiting && several && steps && actions) {
    return (
      <div
        data-bot-item-question="waiting"
        className={cn(
          spacing,
          alongsideContext &&
            'scrollbar-sleek min-w-0 @lg/item-activity:mt-0 @lg/item-activity:overflow-y-auto @lg/item-activity:border-l @lg/item-activity:border-border @lg/item-activity:scroll-py-1 @lg/item-activity:py-1 @lg/item-activity:pr-1 @lg/item-activity:pl-3'
        )}
      >
        <BotItemQuestionStep
          key={steps.askId}
          shape={shape}
          answered={answered}
          steps={steps}
          actions={actions}
          drafts={typed.drafts}
          onDraftChange={typed.setDraft}
          checks={typed.checks}
          onChecksChange={typed.setChecks}
          onDropLine={typed.dropLine}
        />
      </div>
    )
  }
  // A line answered meanwhile shows its answer; its held one is not put back in the box.
  const unsentHeld = botItemUnsentAnswers(stored.held, answered)
  const unsent = !waiting && heldScope && unsentHeld.some(Boolean) ? unsentHeld : null
  // Per held line, what its row hands the box: Other… words or checked options edited since Change
  // are the newer answer, in the held one's place. The line's drafts go with it, Change's copy too.
  const handed = (unsent ?? []).map((entry, index) => {
    if (!entry) {
      return null
    }
    const edit = botItemLineDraftEdit(
      shape.decisions[index]!,
      entry,
      typed.drafts[index] ?? '',
      typed.checks[index]
    )
    return edit ? botItemHeldAnswer(edit) : entry
  })
  // Typed words or checked options left on a line whose ask the agent no longer waits on: shown,
  // never dropped silently.
  const unsentTyped = !waiting
    ? botItemUnsentAnswers(
        shape.decisions.map((decision, index) => {
          const words = typed.drafts[index] ?? ''
          const checked = typed.checks[index]
          return decision.multi && checked
            ? botItemPicksText(decision.replies, checked, words)
            : words
        }),
        answered
      )
    : null
  const shownEnd = botItemShownAskEnd(ended, answered)
  return (
    <div data-bot-item-question={waiting ? 'waiting' : 'closed'} className={spacing}>
      <div className={several ? 'space-y-1.5' : 'space-y-3'}>
        {shape.decisions.map((decision, index) => {
          const words = answered[index]
          // Each line waits until its own reply; the agent stops waiting when it asks again or the item closes.
          const open = waiting && !answers[index] && !words
          const held = handed[index]
          if (words) {
            return (
              <BotItemAnswerLine
                key={decision.question}
                question={decision.question}
                words={words}
                markdown={lines[index]?.markdown}
              />
            )
          }
          if (held && actions) {
            const shown = botItemShownAnswer(held)
            return (
              <div key={decision.question}>
                <BotItemAnswerLine
                  question={decision.question}
                  words={shown.words}
                  // Not sent: into the box, its files and skills too, to send as a comment.
                  onClick={() => {
                    const { text, paths, skills } = botItemHeldAnswersComment(shape, handed)
                    // Held until the box's draft is saved, so a reload can't lose them.
                    if (actions.restore({ words: text, images: paths, skills }, true)) {
                      stored.hold(stored.held.map((entry, index) => (sent?.[index] ? entry : null)))
                      typed.clear(
                        handed.map((entry, index) => (entry ? (typed.drafts[index] ?? '') : null))
                      )
                    }
                  }}
                />
                <BotItemHeldAnswerAttachments images={shown.images} files={shown.files} />
              </div>
            )
          }
          const typedWords = unsentTyped?.[index]?.trim() ?? ''
          if (typedWords && actions) {
            return (
              <div key={decision.question}>
                <BotItemAnswerLine
                  question={decision.question}
                  words={typedWords}
                  // Not sent: into the box as a comment of its own, then its drafts go.
                  onClick={() => {
                    if (actions.restore({ words: typedWords, images: [], skills: [] }, true)) {
                      typed.dropLine(index)
                    }
                  }}
                />
              </div>
            )
          }
          return (
            // A decision's question is unique within its ask.
            <div key={decision.question}>
              <div
                className={cn(
                  open
                    ? actions
                      ? BOT_ITEM_OPEN_QUESTION_TEXT
                      : 'font-semibold [&_p]:font-semibold'
                    : 'font-medium text-muted-foreground [&_*]:text-muted-foreground [&_p]:font-medium'
                )}
              >
                <BotItemMarkdown text={decision.question} />
              </div>
              {open && actions ? (
                <BotItemQuickReplyRows
                  key={askId}
                  question={decision.question}
                  quickReplies={decision.replies}
                  multi={decision.multi === true}
                  sendDisabled={sendDisabled}
                  onPick={(reply, edit) => {
                    const text = botItemQuickReplyText(shape, decision, reply)
                    if (edit) {
                      typed.dropLine(index)
                      actions.edit(text)
                    } else if (sendQuick(text)) {
                      typed.setDraft(index, '')
                    }
                  }}
                  onOther={(words) => {
                    const accepted = sendQuick(words)
                    if (accepted) {
                      typed.dropLine(index)
                    }
                    return accepted
                  }}
                  onAnswerInBox={(words) => {
                    typed.dropLine(index)
                    actions.type(words)
                  }}
                  checked={typed.checks[index] ?? NO_CHECKS}
                  onCheckedChange={(update) =>
                    typed.setChecks(index, (previous) => {
                      const next = update(previous ?? NO_CHECKS)
                      return next.size > 0 ? next : undefined
                    })
                  }
                  other={typed.drafts[index] ?? ''}
                  onOtherChange={(words) => typed.setDraft(index, words)}
                />
              ) : null}
            </div>
          )
        })}
      </div>
      {shownEnd === 'replaced' && onShowLive ? (
        <button
          type="button"
          className="mt-1.5 block rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/50"
          onClick={onShowLive}
        >
          {t('bots.items.ask.replacedByNewer', 'Replaced by a newer question')}
        </button>
      ) : shownEnd ? (
        <div className="mt-1.5 text-xs text-muted-foreground">
          {shownEnd === 'skipped'
            ? t('bots.items.ask.skipped', 'Skipped')
            : t('bots.items.ask.replacedByNewer', 'Replaced by a newer question')}
        </div>
      ) : null}
    </div>
  )
}
