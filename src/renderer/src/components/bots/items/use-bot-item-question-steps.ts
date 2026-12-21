// An ask of several questions, all on one card: a quick reply, or the box's Enter on the line its
// "Replying to" names, picks the line's answer (a picked line reopened is open to it too, its Enter
// replacing the pick); the pick that fills the last open line posts them all as one comment, as
// chat's question card submits on its last answer, and Send posts a partial set, so the agent wakes once. Picks are held on this device
// (the comment box's draft store, so a reload keeps them) until the host has the comment: one the host
// refused for a newer question stays to recover. A held answer keeps the files and skills it was
// sent with (src/shared/bots/bot-item-held-answers). Box words with no line named post at once and
// take the picks along. What each send answers is kept on its pending entry
// (`intent`), so its lines show as sent and can't be sent twice, whatever its words.
import { useCallback, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { botItemAskedIntent, useBotItemAnswerSend } from './bot-item-answer-sent'
import { useBotItemSkippedLines } from './use-bot-item-skipped-lines'
import type { Bot } from '../../../../../shared/bot-types'
import type {
  BotItem,
  BotItemCommentSkill,
  BotItemEvent
} from '../../../../../shared/bots/bot-items'
import type { BotItemQuestionShape } from '../../../../../shared/bots/bot-item-ask'
import type { BotItemQuestionStepsSend } from '../../../../../shared/bots/use-bot-item-question-steps'
import {
  botItemCommentOverLimit,
  botItemHeldAnswer,
  botItemHeldAnswerIsReply,
  botItemHeldAnswersComment,
  botItemLoneCommentOverLimit,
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
import { botItemCommentDraftScope, botItemReplyTargetDrafts } from './bot-item-comment-draft'
import { botItemHeldAnswersScope, useBotItemHeldAnswers } from './bot-item-held-answers'
import { useBotItemReopenedLine } from './bot-item-other-drafts'
import type {
  BotItemQuestionSteps,
  BotItemQuickReplyActions,
  StepsOverride
} from './bot-item-question-steps-types'
import {
  readNativeChatComposerDraft,
  subscribeToNativeChatComposerDraft
} from '../../native-chat/drafts/native-chat-composer-draft-store'

const NO_ASK: BotItemQuestionShape = { body: '', decisions: [] }

const useBotItemReplyTarget = createBotItemReplyTargetHook(
  { useCallback, useLayoutEffect, useRef, useSyncExternalStore },
  botItemReplyTargetDrafts
)

export type { BotItemQuestionSteps, BotItemQuickReplyActions }
/** The box's Enter held its answer on the ask's line, cleared to answer the next open line. */
export type BotItemHeldInBox = { heldAskId: string }

export function useBotItemQuestionSteps(
  bot: Bot,
  item: BotItem,
  events: readonly BotItemEvent[],
  /** `questionId`: the ask the text answers, so a reply that lands after a new question is refused;
   *  `plain`: it answers none; `intent`: what it answers, kept on this device. */
  sendComment: BotItemQuestionStepsSend,
  pending: readonly BotItemPendingComment[],
  /** The item's Activity is read: until then a question may be there unseen. */
  eventsRead = false
) {
  // An answer sent closes the item where it floats (the Activity popover).
  const send = useBotItemAnswerSend(sendComment)
  // As cheap as the box's own waiting-line read, on each render.
  const asked = botItemWaitingAsk(item, events)
  const waiting = asked && asked.shape.decisions.length > 1 ? asked : null
  const askId = waiting?.askId ?? ''
  const shape = waiting?.shape ?? NO_ASK
  // One question, or one in prose: the box names it until its × closes.
  const oneLine = waiting ? null : botItemWaitingLine(item, events)
  const boxScope = botItemCommentDraftScope(bot, item.uid)
  const heldScope = botItemHeldAnswersScope(bot, item.uid, askId)
  const { held, hold } = useBotItemHeldAnswers(heldScope, shape, boxScope)
  const sent = botItemSentAnswers(pending)
  const sending = (waiting && sent.get(askId)) || null
  const skipping = pending.find(
    (entry) => entry.intent?.askId === askId && !entry.failed && entry.skipped?.length
  )?.skipped
  const subscribeBox = useCallback(
    (listener: () => void) => subscribeToNativeChatComposerDraft(boxScope, listener),
    [boxScope]
  )
  // Words or an attachment alike start a draft.
  const boxEmpty = useSyncExternalStore(subscribeBox, () => {
    const box = readNativeChatComposerDraft(boxScope)
    return box.text.trim() === '' && box.images.length === 0
  })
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
  // The line Change reopened, else one whose Other… words were edited since: open past a remount too.
  const [reopened, setReopenedAt, settle] = useBotItemReopenedLine(bot, item, askId, shape, picks)
  const skippedState = useBotItemSkippedLines(bot, item.uid, askId, shape, lines, picks)
  const { skipped, setSkipped, canSkip } = skippedState
  const eligible = (index: number): boolean =>
    lines.includes(index) && !skipped.includes(index) && (!picks[index] || index === reopened)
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
  ): BotItemHeldAnswersLimit | BotItemHeldInBox | null => {
    const next = picks.map((pick, at) => (at === index ? answer : pick))
    const drafting = boxEmpty || target.hidden ? null : target.line?.id
    const settled = (at: number): boolean =>
      (at === index || at !== reopened) &&
      ((fromBox && at === index) || drafting !== `${askId}:${at}`)
    const comment = holdOnly ? null : botItemHeldAnswersComment(shape, next)
    const over = comment ? botItemCommentOverLimit(comment) : null
    if (over) {
      return over
    }
    hold(stored(index, answer))
    setSkipped(index, false)
    if (comment && lines.every((at) => next[at] && settled(at))) {
      post(comment)
      return null
    }
    return { heldAskId: askId }
  }
  const pick = useLatestHandler(
    (index: number, words: string, holdOnly?: boolean): BotItemHeldAnswersLimit | null => {
      if (!lines.includes(index)) {
        return null
      }
      // Its pick again on a reopened line keeps it, and settles the line as a new answer would.
      const result =
        words && (!botItemHeldAnswerIsReply(held[index], words) || index === reopened)
          ? holdOrSend(index, botItemHeldAnswer(words), false, holdOnly === true)
          : null
      const over = result && !('heldAskId' in result) ? result : null
      if (!over && index === reopened) {
        setReopenedAt(null)
      }
      if (!words && held[index]) {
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
    setReopenedAt(null)
    setSkipped(index, false)
    target.bind(`${askId}:${index}`)
    if (held[index]) {
      hold(stored(index, null))
    }
  })
  // A draft on the line skipped keeps its words and answers no line.
  const skip = (index: number, on: boolean): void => {
    if (on && !boxEmpty && target.line?.id === `${askId}:${index}`) {
      target.none()
    }
    setSkipped(index, on)
  }
  const sendPicks = useLatestHandler(
    (override?: StepsOverride): ReturnType<BotItemQuestionSteps['send']> => {
      const apply = override && eligible(override.index) ? override : null
      const posting = picks.map((pick, at) =>
        apply && at === apply.index ? (apply.words ? botItemHeldAnswer(apply.words) : null) : pick
      )
      if (posting.some(Boolean)) {
        const comment = botItemHeldAnswersComment(shape, posting)
        const over = botItemCommentOverLimit(comment)
        if (over) {
          return over
        }
        if (apply) {
          if (apply.index === reopened) {
            setReopenedAt(null)
          }
          hold(stored(apply.index, posting[apply.index] ?? null))
        }
        const skipped = lines.filter((index) => !posting[index])
        post(comment, skipped.length ? skipped : undefined)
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
    ): BotItemHeldAnswersLimit | BotItemHeldInBox | null => {
      if (!waiting) {
        const over = botItemLoneCommentOverLimit(text, paths, skills)
        if (over) {
          return over
        }
        target.release()
        // Naming the question it answers, so a reply that lands after the agent asked anew is
        // refused; else a comment of its own, never left for the host to take as an answer.
        const questionId = oneLine?.id === replyingTo ? oneLine.eventId : undefined
        // Answering the one question: what it answers stays with the send.
        const intent =
          questionId !== undefined
            ? (botItemAskedIntent(asked, text) ?? { askId: questionId, shape: NO_ASK, answers: [] })
            : undefined
        send(text, paths, questionId, questionId === undefined, skills, undefined, intent)
        return null
      }
      const answer = botItemHeldAnswer(text, paths, skills)
      const line = shape.decisions.findIndex((_, index) => replyingTo === `${askId}:${index}`)
      // The reply target decides which line the box names; it names only open lines.
      if (lines.includes(line)) {
        // Words, files and skills alike count as a pick: the line folds to them and the box names the
        // next open line, or, on the last open line, they all go.
        const result = holdOrSend(line, answer, true)
        if (!result || 'heldAskId' in result) {
          target.release()
          // Its line folds to the box's words, over any Other… words; another reopened line still waits.
          settle(line)
        }
        return result
      } else if (picks.some(Boolean)) {
        // The picks name their lines; the words ride along answering none.
        const comment = botItemHeldAnswersComment(shape, picks, answer)
        const over = botItemCommentOverLimit(comment)
        if (over) {
          return over
        }
        target.release()
        // Any skip closes the ask, so every line it leaves unanswered is named, as Send does.
        post(comment, skipped.length ? lines.filter((at) => !picks[at]) : undefined)
      } else {
        const over = botItemLoneCommentOverLimit(text, paths, skills)
        if (over) {
          return over
        }
        target.release()
        send(text, paths, undefined, true, skills)
      }
      return null
    }
  )
  const answerNone = useLatestHandler(() => target.none())
  // Several questions: the line's own edit or Type your answer already bound its line (`steps.bind`).
  const answerWaiting = useLatestHandler(() => {
    if (!waiting && open[0]) {
      target.bind(open[0].id)
    }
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
        skipped,
        skip: canSkip ? skip : undefined,
        send: sendPicks,
        sending:
          lines.length === 0 &&
          pending.some(({ failed, intent }) => !failed && intent?.askId === askId)
      }
    : null
  const quick = useLatestHandler((text: string): BotItemHeldAnswersLimit | null => {
    const over = botItemLoneCommentOverLimit(text)
    if (over) {
      return over
    }
    send(text, [], asked?.askId, undefined, undefined, undefined, botItemAskedIntent(asked, text))
    return null
  })
  return {
    steps,
    sent,
    quick,
    fromBox,
    answerNone,
    answerWaiting,
    waitingLine: target.line,
    replyMark: target
  }
}
