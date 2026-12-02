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
import { useBotItemMultiAnswers } from './bot-item-line-checks'
import type { BotItemQuestionSteps, BotItemSendOverride } from './bot-item-question-steps-types'
import { botItemAskIntent, botItemAskLineIndex } from './bot-item-ask-lines'

export type {
  BotItemQuestionSteps,
  BotItemQuickReplyActions
} from './bot-item-question-steps-types'

const NO_ASK: BotItemQuestionShape = { body: '', decisions: [] }

const asHeldAnswer = (next: string | BotItemHeldAnswer): BotItemHeldAnswer =>
  typeof next === 'string' ? botItemHeldAnswer(next) : next

const useBotItemReplyTarget = createBotItemReplyTargetHook(
  { useCallback, useLayoutEffect, useRef, useSyncExternalStore },
  botItemReplyTargetDrafts
)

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
  // `fromBox`, uses those words up). An answer taking them past one comment's limit is refused.
  const holdOrSend = (
    index: number,
    answer: BotItemHeldAnswer,
    fromBox = false,
    holdOnly = false
  ): BotItemHeldAnswersLimit | null => {
    const next = picks.map((pick, at) => (at === index ? answer : pick))
    const over = holdOnly ? null : botItemHeldAnswersOverLimit(shape, next)
    if (!over) {
      hold(stored(index, answer))
    }
    const settled = (at: number): boolean =>
      (at === index || at !== reopened) && ((fromBox && at === index) || draftingLine !== at)
    if (!over && !holdOnly && lines.every((at) => next[at] && settled(at))) {
      post(botItemHeldAnswersComment(shape, next))
    }
    return over
  }
  const pick = useLatestHandler(
    (index: number, next: string | BotItemHeldAnswer, holdOnly?: boolean) => {
      if (!lines.includes(index)) {
        return null
      }
      const answer = asHeldAnswer(next)
      // Its pick again on a reopened line keeps it, and settles the line as a new answer would.
      const over =
        answer.words && (!botItemHeldAnswerIsReply(held[index], answer.words) || index === reopened)
          ? holdOrSend(index, answer, false, holdOnly === true)
          : null
      // Refused, the line stays as it was: shown, its rows checked.
      if (!over) {
        setReopenedAt((at) => (at?.askId === askId && at.index === index ? null : at))
        multi.clear(index)
      }
      if (!answer.words && held[index]) {
        hold(stored(index, null))
      }
      return over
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
    (override?: BotItemSendOverride): ReturnType<BotItemQuestionSteps['send']> => {
      const apply = override && eligible(override.index) ? override : null
      const applied = apply?.words ? asHeldAnswer(apply.words) : null
      // What the card shows goes, a pick-several line's rows as checked here.
      const posting = multi
        .shown(picks, lines)
        .map((pick, at) => (apply && at === apply.index ? applied : pick))
      if (posting.some(Boolean)) {
        const over = botItemHeldAnswersOverLimit(shape, posting)
        if (over) {
          return over
        }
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
      const together =
        line !== null ? picks.map((pick, at) => (at === line ? answer : pick)) : picks
      const over = botItemHeldAnswersOverLimit(shape, together, line !== null ? undefined : answer)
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
