// An ask of several questions, all on one card: a quick reply, or the box's Enter on the line its
// "Replying to" names, picks the line's answer (a picked line reopened is open to it too, its Enter
// replacing the pick); the pick that fills the last open line posts them all as one comment, as
// chat's question card submits on its last answer, and Send posts a partial set, so the agent wakes once. Picks are held on this device
// (the comment box's draft store, so a reload keeps them) until the host has the comment: one the host
// refused for a newer question stays to recover. A held answer keeps the files and skills it was
// sent with (src/shared/bots/bot-item-held-answers). Box words with no line named post at once and
// take the picks along. What each send answers is kept on its pending entry
// (`intent`), so its lines show as sent and can't be sent twice, whatever its words.
import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { Bot } from '../../../../../shared/bot-types'
import type {
  BotItem,
  BotItemCommentSkill,
  BotItemEvent
} from '../../../../../shared/bots/bot-items'
import type { BotItemQuestionShape } from '../../../../../shared/bots/bot-item-ask'
import type { BotItemQuestionStepsSend } from '../../../../../shared/bots/use-bot-item-question-steps'
import {
  botItemHeldAnswer,
  botItemHeldAnswerIsReply,
  botItemHeldAnswersComment,
  botItemHeldAnswersOverLimit,
  type BotItemHeldAnswer,
  type BotItemHeldAnswersLimit,
  type BotItemHeldComment
} from '../../../../../shared/bots/bot-item-held-answers'
import {
  botItemAskLine,
  botItemWaitingAsk,
  botItemWaitingLine
} from '../../../../../shared/bots/bot-item-question-answers'
import {
  botItemWaitsOnNoQuestion,
  createBotItemReplyTargetHook
} from '../../../../../shared/bots/bot-item-reply-target'
import type { BotItemPendingComment } from '../../../../../shared/bots/bot-item-pending-comments'
import { botItemSentAnswers } from '../../../../../shared/bots/bot-item-sent-answers'
import {
  botItemCommentDraftScope,
  botItemReplyTargetDrafts,
  useBotItemCommentBoxEmpty
} from './bot-item-comment-draft'
import { botItemHeldAnswersScope, useBotItemHeldAnswers } from './bot-item-held-answers'
import { useBotItemMultiAnswers, type BotItemLineChecks } from './bot-item-line-checks'
import { botItemAskIntent, botItemAskLineIndex } from './bot-item-ask-lines'

const NO_ASK: BotItemQuestionShape = { body: '', decisions: [] }

type BotItemSendOverride = { index: number; words: string | BotItemHeldAnswer | null }

const asHeldAnswer = (next: string | BotItemHeldAnswer): BotItemHeldAnswer =>
  typeof next === 'string' ? botItemHeldAnswer(next) : next

const useBotItemReplyTarget = createBotItemReplyTargetHook(
  { useCallback, useLayoutEffect, useRef, useSyncExternalStore },
  botItemReplyTargetDrafts
)

export type BotItemQuestionSteps = {
  askId: string
  shape: BotItemQuestionShape
  /** Per line, the answer picked here and not sent yet; only on lines still open to a pick. */
  picks: readonly (BotItemHeldAnswer | null)[]
  /** The lines still open to a pick: no comment answered them, and no send of them is on its way. */
  lines: readonly number[]
  /** A quick reply: picks it, or swaps it for the line's other pick; picked again, it stays.
   *  `holdOnly`: held without posting, though it fills the last open line (another line is about to
   *  reopen). */
  pick: (index: number, words: string | BotItemHeldAnswer, holdOnly?: boolean) => void
  /** Editing a line in the comment box takes it over: its pick goes, and the box answers it. */
  bind: (index: number) => void
  /** The picked line shown open to change: the box answers it, its pick kept until a new answer. */
  reopened: number | null
  /** Reopen a picked line; its pick again, or the box's Enter, folds it back. */
  reopen: (index: number) => void
  /** Send: the picks post as one comment, optionally applying the shown line's uncommitted answer
   *  (or clearing it when `words` is null) in the same write. `empty`: none picked; `none`: no line is open. */
  send: (override?: BotItemSendOverride) => 'sent' | 'empty' | 'none'
  /** No line open, and a send of them on its way (not failed): Send reads as sending until the read. */
  sending: boolean
  /** The comment box has no words or images: a held answer can go back in without mixing. */
  boxEmpty: boolean
  /** The line index the box's unsent draft answers (null when empty or answering no line). */
  draftingLine: number | null
  /** The box holds a comment of its own (its "Replying to" closed with ×), or words that answered an
   *  older question (a refused reply put back, or a draft whose line went): Type your answer… only
   *  focuses it, never naming a line for them. */
  boxPlain: boolean
}

export type BotItemQuickReplyActions = {
  send: (text: string) => void
  edit: (text: string) => void
  /** A held answer back into the box, its files and skills too, to change and hold again; `plain`:
   *  answers held for an earlier ask, as a comment of its own answering no line. True once the box's
   *  draft is saved, when the held copy may go. */
  restore: (answer: BotItemHeldAnswer, plain?: boolean) => boolean
  /** Answer in the comment box: it takes focus, glowing once, with `words` after its own. */
  type: (words?: string) => void
  /** Focus the box as it is: its words, attachments and the line it answers stay. */
  focus: () => void
  /** Pick-several lines' checked rows, by line id; the box's Enter answers with them first. */
  checks?: BotItemLineChecks
  /** The waiting ask of several questions, all its lines at once. */
  steps?: BotItemQuestionSteps | null
  /** Per ask, the answers of its sends on their way, by line. */
  sent?: ReadonlyMap<string, readonly (string | null)[]>
}

export function useBotItemQuestionSteps(
  bot: Bot,
  item: BotItem,
  events: readonly BotItemEvent[],
  /** `questionId`: the ask the text answers, so a reply that lands after a new question is refused;
   *  `plain`: it answers none; `intent`: what it answers, kept on this device. */
  send: BotItemQuestionStepsSend,
  pending: readonly BotItemPendingComment[],
  /** The item's Activity is read: until then a question may be there unseen. */
  eventsRead = false
) {
  // As cheap as the box's own waiting-line read, on each render.
  const asked = botItemWaitingAsk(item, events)
  const waiting = asked && asked.shape.decisions.length > 1 ? asked : null
  const askId = waiting?.askId ?? ''
  const shape = waiting?.shape ?? NO_ASK
  // One question, or one in prose: the box names it until its × closes.
  const oneLine = waiting ? null : botItemWaitingLine(item, events)
  const heldScope = botItemHeldAnswersScope(bot, item.uid, askId)
  const { held, hold } = useBotItemHeldAnswers(heldScope, shape)
  const sent = botItemSentAnswers(pending)
  const sending = (waiting && sent.get(askId)) || null
  const skipping = pending.find(
    (entry) => entry.intent?.askId === askId && !entry.failed && entry.skipped?.length
  )?.skipped
  const boxScope = botItemCommentDraftScope(bot, item.uid)
  const boxEmpty = useBotItemCommentBoxEmpty(boxScope)
  const multi = useBotItemMultiAnswers(askId, shape, held)
  // Open to a pick: no comment answered it (a plain comment read by order gives way to a pick), and
  // no send of it is on its way.
  const lines = shape.decisions.flatMap((_, index) =>
    (!waiting?.answers[index] || (waiting.byOrder[index] && held[index])) &&
    !sending?.[index] &&
    !skipping?.includes(index)
      ? [index]
      : []
  )
  // A line another client answered meanwhile keeps that answer; its pick is dropped.
  const picks = shape.decisions.map((_, at) => (lines.includes(at) ? (held[at] ?? null) : null))
  const [reopenedAt, setReopenedAt] = useState<{ askId: string; index: number } | null>(null)
  const reopened = reopenedAt?.askId === askId && picks[reopenedAt.index] ? reopenedAt.index : null
  const eligible = (index: number): boolean =>
    lines.includes(index) && (!picks[index] || index === reopened)
  // The line the box's draft answers, taken when its first words arrived (typed, pasted, dictated or
  // restored alike: the box's draft store says). A one-question ask's line goes once its answer is
  // on its way.
  const open = waiting
    ? lines.filter(eligible).map((index) => botItemAskLine(askId, shape, index))
    : oneLine && !pending.some((entry) => !entry.failed && entry.intent?.askId === oneLine.eventId)
      ? [oneLine]
      : []
  // A draft started on a picked line stays its answer, even once the line folds or the app restarts.
  const target = useBotItemReplyTarget(
    boxScope,
    open,
    boxEmpty,
    botItemWaitsOnNoQuestion(item, asked, eventsRead),
    waiting ? lines.map((index) => botItemAskLine(askId, shape, index)) : []
  )
  const lineOf = (id: string | null | undefined) => botItemAskLineIndex(askId, shape, id)
  const draftingLine = boxEmpty || target.hidden ? null : lineOf(target.line?.id)
  const singleIntent = (text: string) => botItemAskIntent(asked, text)
  // Stored picks: a line a comment answered by name loses its pick; one on its way keeps it, to
  // recover if the host refuses it.
  const stored = (index: number, answer: BotItemHeldAnswer | null): (BotItemHeldAnswer | null)[] =>
    shape.decisions.map((_, at) => {
      if (at === index) {
        return answer
      }
      return waiting?.answers[at] && !waiting.byOrder[at] ? null : (held[at] ?? null)
    })
  const post = (
    { text, paths, skills, answers, rideAlongText }: BotItemHeldComment,
    skipped?: readonly number[]
  ): void =>
    send(text, paths, askId, undefined, skills, skipped, { askId, shape, answers, rideAlongText })
  // Held until the last open line has an answer: then every answer goes, the held copy kept to recover.
  // What the card shows is what goes: a folded line counts as answered, while the line shown open to
  // change, or one the box's unsent words name, waits for its new answer (only the box's own Enter,
  // `fromBox`, uses those words up).
  const holdOrSend = (
    index: number,
    answer: BotItemHeldAnswer,
    fromBox = false,
    holdOnly = false
  ): void => {
    hold(stored(index, answer))
    if (holdOnly) {
      return
    }
    const next = picks.map((pick, at) => (at === index ? answer : pick))
    const settled = (at: number): boolean =>
      (at === index || at !== reopened) && ((fromBox && at === index) || draftingLine !== at)
    if (lines.every((at) => next[at] && settled(at))) {
      post(botItemHeldAnswersComment(shape, next))
    }
  }
  const pick = useLatestHandler(
    (index: number, next: string | BotItemHeldAnswer, holdOnly?: boolean) => {
      if (!lines.includes(index)) {
        return
      }
      if (index === reopened) {
        setReopenedAt(null)
      }
      multi.clear(index)
      const words = typeof next === 'string' ? next : next.words
      if (!words) {
        if (held[index]) {
          hold(stored(index, null))
        }
        return
      }
      const answer = asHeldAnswer(next)
      // Its pick again on a reopened line keeps it, and settles the line as a new answer would.
      if (!botItemHeldAnswerIsReply(held[index], answer.words) || index === reopened) {
        holdOrSend(index, answer, false, holdOnly === true)
      }
    }
  )
  const reopen = useLatestHandler((index: number) => {
    setReopenedAt({ askId, index })
    // A draft keeps the line it started on; an empty box names the reopened line, "Replying to" shown.
    if (boxEmpty) {
      target.bind(`${askId}:${index}`)
      target.show()
    }
  })
  const bind = useLatestHandler((index: number) => {
    // A draft already in the box for another line keeps that line; never retarget it.
    if (draftingLine !== null && draftingLine !== index) {
      return
    }
    setReopenedAt(null)
    target.bind(`${askId}:${index}`)
    multi.seed(index)
    if (held[index]) {
      hold(stored(index, null))
    }
  })
  const sendPicks = useLatestHandler(
    (override?: BotItemSendOverride): 'sent' | 'empty' | 'none' => {
      const apply = override && eligible(override.index) ? override : null
      const applied = apply?.words ? asHeldAnswer(apply.words) : null
      // What the card shows goes, a pick-several line's rows as checked here.
      const posting = multi
        .shown(picks, lines)
        .map((pick, at) => (apply && at === apply.index ? applied : pick))
      if (posting.some(Boolean)) {
        setReopenedAt(null)
        if (posting.some((answer, at) => answer !== picks[at])) {
          const base = stored(-1, null)
          hold(base.map((entry, at) => (lines.includes(at) ? posting[at]! : entry)))
        }
        lines.forEach(multi.clear)
        const skipped = lines.filter((index) => !posting[index])
        post(botItemHeldAnswersComment(shape, posting), skipped.length ? skipped : undefined)
        return 'sent'
      }
      return lines.length > 0 ? 'empty' : 'none'
    }
  )
  const fromBox = useLatestHandler(
    (
      text: string,
      paths: readonly string[],
      replyingTo: string | null,
      skills?: readonly BotItemCommentSkill[]
    ): BotItemHeldAnswersLimit | null => {
      if (!waiting) {
        target.release()
        // Naming the question it answers, so a reply that lands after the agent asked anew is
        // refused; else a comment of its own, never left for the host to take as an answer.
        const questionId =
          oneLine !== null && replyingTo === oneLine.id ? oneLine.eventId : undefined
        const words =
          questionId !== undefined && oneLine && asked
            ? multi.one(asked.shape, oneLine.id, text)
            : text
        // Answering the one question: what it answers stays with the send.
        const intent =
          questionId !== undefined
            ? (singleIntent(words) ?? { askId: questionId, shape: NO_ASK, answers: [] })
            : undefined
        send(words, paths, questionId, questionId === undefined, skills, undefined, intent)
        return null
      }
      const found = lineOf(replyingTo)
      // The reply target decides which line the box names; it names only open lines.
      const line = found !== null && lines.includes(found) ? found : null
      const typed = botItemHeldAnswer(text, paths, skills)
      const answer = line === null ? typed : multi.fromBox(line, typed, text)
      // The held answers go as one comment: what one comment can't carry stays in the box.
      const over = botItemHeldAnswersOverLimit(
        line !== null ? picks.map((pick, at) => (at === line ? answer : pick)) : [...picks, answer]
      )
      if (over) {
        return over
      }
      target.release()
      if (line !== null) {
        multi.clear(line)
        // Words, files and skills alike count as a pick: the line folds to them and the box names the
        // next open line, or, on the last open line, they all go.
        holdOrSend(line, answer, true)
        // Another line reopened still waits for its own new answer.
        if (line === reopened) {
          setReopenedAt(null)
        }
      } else if (picks.some(Boolean)) {
        // The picks name their lines; the words ride along answering none.
        post(botItemHeldAnswersComment(shape, picks, answer))
      } else {
        send(text, paths, undefined, true, skills)
      }
      return null
    }
  )
  const answerNone = useLatestHandler(() => target.none())
  /** Answer the waiting question in the box: false, and nothing changes, when the box holds a
   *  comment of its own or an older question's words, which only take focus (`replacing`: its words
   *  are about to be replaced, so it names the line anyway). Several questions: the line's own edit
   *  or Type your answer already bound its line (`steps.bind`). */
  const answerWaiting = useLatestHandler((replacing = false): boolean => {
    const takes = replacing || boxEmpty || !(target.hidden || target.stale)
    if (takes && !waiting && open[0]) {
      target.bind(open[0].id)
    }
    return takes
  })
  // Read fresh each render, as the waiting ask is.
  const steps: BotItemQuestionSteps | null = waiting
    ? {
        askId,
        shape,
        picks,
        lines,
        pick,
        bind,
        reopened,
        reopen,
        send: sendPicks,
        sending:
          lines.length === 0 &&
          pending.some(({ failed, intent }) => !failed && intent?.askId === askId),
        boxEmpty,
        draftingLine,
        // Words in the box that are a comment of their own, or answered an older question.
        boxPlain: !boxEmpty && (target.hidden || target.stale)
      }
    : null
  const quick = useLatestHandler((text: string) =>
    send(text, [], asked?.askId, undefined, undefined, undefined, singleIntent(text))
  )
  return {
    steps,
    sent,
    quick,
    fromBox,
    answerNone,
    answerWaiting,
    waitingLine: target.line,
    replyMark: target,
    checks: multi.checks
  }
}
