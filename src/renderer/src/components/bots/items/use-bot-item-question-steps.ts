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
import { BOTS_ITEM_COMMENT_PLAIN_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import type { BotRef } from '@/lib/bot-hosts'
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
  type BotItemHeldAnswer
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
  botItemCommentDraftState,
  botItemDraftReplyIntent,
  botItemOpenDraftLines,
  botItemRecoveredReplyLine,
  botItemReplyTargetDrafts,
  botItemVisibleRecoveredReply,
  useBotItemCommentDraftState
} from './bot-item-comment-draft'
import {
  botItemCommentTextLimit,
  botItemHeldAnswersScope,
  prepareBotItemHeldAnswers,
  prepareBotItemBoxReply,
  type BotItemAnswerOverride,
  type BotItemCommentLimit,
  type BotItemDesktopHeldComment,
  type BotItemQuestionSteps,
  useBotItemHeldAnswers
} from './bot-item-held-answers'
import { botHostTakes } from '../bot-host-capability'

const NO_ASK: BotItemQuestionShape = { body: '', decisions: [] }

const useBotItemReplyTarget = createBotItemReplyTargetHook(
  { useCallback, useLayoutEffect, useRef, useSyncExternalStore },
  botItemReplyTargetDrafts
)

export type { BotItemQuestionSteps, BotItemQuickReplyActions } from './bot-item-held-answers'

export function useBotItemQuestionSteps(
  bot: BotRef,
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
  // Words or an attachment alike start a draft.
  const boxState = useBotItemCommentDraftState(boxScope)
  const boxEmpty = boxState === 'empty'
  const recoveredLine = (state: string) =>
    botItemRecoveredReplyLine(bot, item, eventsRead ? events : [], oneLine, state, pending)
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
    : botItemOpenDraftLines(oneLine, pending)
  // A draft started on a picked line stays its answer, even once the line folds or the app restarts.
  const target = useBotItemReplyTarget(
    boxScope,
    open,
    boxEmpty,
    botItemWaitsOnNoQuestion(item, asked, eventsRead),
    waiting ? lines.map((index) => botItemAskLine(askId, shape, index)) : [],
    botItemVisibleRecoveredReply(recoveredLine(boxState))
  )
  const editing = !boxEmpty && target.line !== null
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
    { text, paths, skills, answers, rideAlongText, rideAlongSkills }: BotItemDesktopHeldComment,
    skipped?: readonly number[]
  ): void =>
    send(text, paths, askId, undefined, skills, skipped, {
      askId,
      shape,
      answers,
      rideAlongText,
      rideAlongSkills
    })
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
    const drafting = boxEmpty || target.hidden ? null : target.line?.id
    const settled = (at: number): boolean =>
      (at === index || at !== reopened) &&
      ((fromBox && at === index) || drafting !== `${askId}:${at}`)
    if (lines.every((at) => next[at] && settled(at))) {
      const comment = botItemHeldAnswersComment(shape, next)
      if (!botItemCommentTextLimit(comment.text)) {
        post(comment)
      }
    }
  }
  const pick = useLatestHandler((index: number, words: string, holdOnly?: boolean) => {
    if (!lines.includes(index)) {
      return
    }
    if (index === reopened) {
      setReopenedAt(null)
    }
    if (!words) {
      if (held[index]) {
        hold(stored(index, null))
      }
      return
    }
    // Its pick again on a reopened line keeps it, and settles the line as a new answer would.
    if (!botItemHeldAnswerIsReply(held[index], words) || index === reopened) {
      holdOrSend(index, botItemHeldAnswer(words), false, holdOnly === true)
    }
  })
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
    target.bind(`${askId}:${index}`)
    if (held[index]) {
      hold(stored(index, null))
    }
  })
  const sendPicks = useLatestHandler(
    (override?: BotItemAnswerOverride): ReturnType<BotItemQuestionSteps['send']> => {
      const apply = override && eligible(override.index) ? override : undefined
      const { posting, comment, limit } = prepareBotItemHeldAnswers(shape, picks, apply)
      if (editing || (limit && !apply)) {
        return 'none'
      }
      if (posting.some(Boolean)) {
        if (apply) {
          if (apply.index === reopened) {
            setReopenedAt(null)
          }
          hold(stored(apply.index, posting[apply.index] ?? null))
        }
        if (limit) {
          return 'held'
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
    ): BotItemCommentLimit | null => {
      const recovery = recoveredLine(botItemCommentDraftState(boxScope))
      if (recovery === 'sending') {
        return { kind: 'answer-in-flight' }
      }
      const recoveredCurrent = recovery != null && replyingTo === recovery.id
      const separate = recovery === undefined ? target.separate : !recoveredCurrent
      if (!waiting || separate) {
        if (separate && !botHostTakes(bot, BOTS_ITEM_COMMENT_PLAIN_RUNTIME_CAPABILITY)) {
          return { kind: 'separate-comment-unsupported' }
        }
        const limit = botItemCommentTextLimit(text)
        if (limit) {
          return limit
        }
        target.release()
        // Naming the question it answers, so a reply that lands after the agent asked anew is
        // refused; else a comment of its own, never left for the host to take as an answer.
        const questionId =
          !separate && oneLine !== null && replyingTo === oneLine.id ? oneLine.eventId : undefined
        const intent = botItemDraftReplyIntent(questionId, asked, text, recoveredCurrent)
        send(text, paths, questionId, questionId === undefined, skills, undefined, intent)
        return null
      }
      const answer = botItemHeldAnswer(text, paths, skills)
      const line = shape.decisions.findIndex((_, index) => replyingTo === `${askId}:${index}`)
      // The reply target decides which line the box names; it names only open lines.
      const answering = line !== -1 && lines.includes(line)
      // The held answers go as one comment: what one comment can't carry stays in the box.
      const { limit, rideAlong } = prepareBotItemBoxReply(
        shape,
        picks,
        answer,
        answering ? line : null,
        text
      )
      if (limit) {
        return limit
      }
      target.release()
      if (answering) {
        // Words, files and skills alike count as a pick: the line folds to them and the box names the
        // next open line, or, on the last open line, they all go.
        holdOrSend(line, answer, true)
        // Another line reopened still waits for its own new answer.
        if (line === reopened) {
          setReopenedAt(null)
        }
      } else if (rideAlong) {
        // The picks name their lines; the words ride along answering none.
        post(rideAlong)
      } else {
        send(text, paths, undefined, true, skills)
      }
      return null
    }
  )
  const answerNone = useLatestHandler(() => target.none(true))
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
        send: sendPicks,
        boxBusy: !boxEmpty,
        editing,
        textLimit: (override) =>
          prepareBotItemHeldAnswers(
            shape,
            picks,
            override && eligible(override.index) ? override : undefined
          ).limit,
        sending:
          lines.length === 0 &&
          pending.some(({ failed, intent }) => !failed && intent?.askId === askId)
      }
    : null
  const quick = useLatestHandler((text: string) => {
    const intent = botItemDraftReplyIntent(asked?.askId, asked, text)
    send(text, [], asked?.askId, undefined, undefined, undefined, intent)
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
