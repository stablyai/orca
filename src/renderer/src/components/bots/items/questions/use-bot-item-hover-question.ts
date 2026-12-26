// Shared answer-sending and multi-question step state for the right-panel Items list hover card,
// reusing the item view's pending-comment and question-step hooks directly.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { Bot } from '../../../../../../shared/bot-types'
import type { BotItem, BotItemEvent } from '../../../../../../shared/bots/items/bot-items'
import {
  botItemQuickReplyText,
  type BotItemQuestionShape,
  type BotItemQuickReply
} from '../../../../../../shared/bots/items/bot-item-ask'
import { botItemHeldAnswersLimitNotice } from './bot-item-held-answers'
import { useBotItemPendingComments } from '../comments/use-bot-item-pending-comments'
import { useBotItemQuestionSteps } from './use-bot-item-question-steps'

function questionEventOf(item: BotItem, question: NonNullable<BotItem['question']>): BotItemEvent {
  const decisions = question.decisions ?? []
  const ask =
    decisions.length > 0
      ? {
          ...(question.gist ? { context: question.gist } : {}),
          questions: decisions.map((decision) => {
            const recommended = decision.replies.findIndex((reply) => reply.recommended)
            return {
              prompt: decision.question,
              options: decision.replies.map((reply) => ({
                label: reply.label,
                ...(reply.detail ? { detail: reply.detail } : {})
              })),
              ...(recommended !== -1 ? { recommended } : {}),
              ...(decision.multi ? { multi: true as const } : {})
            }
          })
        }
      : undefined
  return {
    id: question.eventId,
    kind: 'commented',
    actor: { kind: 'bot', botId: item.owner.botId, chatId: item.chat.id },
    data: { text: question.text, ...(ask ? { ask } : {}) },
    at: item.updatedAt
  }
}

export function useBotItemHoverQuestion({
  bot,
  item,
  question,
  onOpen,
  onClose
}: {
  bot: Bot
  item: BotItem
  question: NonNullable<BotItem['question']>
  onOpen: () => void
  onClose: () => void
}) {
  const t = useTranslate()
  const hostOffline = useBotHostOffline(bot.hostId)
  const events = useMemo(() => [questionEventOf(item, question)], [item, question])
  const pending = useBotItemPendingComments(bot, item.uid, events)
  const sentOnPick = useRef(false)
  const sendLatest = useLatestHandler(((text, paths = [], ...rest) => {
    sentOnPick.current = true
    pending.send(text, paths, item.lastEventId, ...rest)
  }) satisfies Parameters<typeof useBotItemQuestionSteps>[3])
  const { steps, sent, quick } = useBotItemQuestionSteps(
    bot,
    item,
    events,
    sendLatest,
    pending.shown,
    true
  )
  const [sendingPick, setSendingPick] = useState<{ step: number; label: string } | null>(null)
  const answeredHere = useRef<string | null>(null)
  const focusNextStep = useRef(false)
  const stepsRef = useRef<HTMLDivElement | null>(null)

  // Keep options disabled whenever an in-flight, delivered, or failed send exists for this ask so a
  // failed answer stays on the item's Retry card and cannot be sent twice from the hover card.
  const askPending = pending.shown.find(
    (entry) => entry.intent?.askId === question.eventId || entry.origin === question.eventId
  )
  const sending = Boolean(askPending && !askPending.failed && askPending.eventId === null)
  const delivered = Boolean(askPending && !askPending.failed && askPending.eventId !== null)

  useEffect(() => {
    if (answeredHere.current === question.eventId && delivered) {
      answeredHere.current = null
      onClose()
    }
  }, [delivered, onClose, question.eventId])

  const decisions = question.decisions ?? []
  const multiQuestion = decisions.length > 1
  const openStep = (() => {
    if (!multiQuestion || !steps) {
      return 0
    }
    const waits = (index: number): boolean => !steps.picks[index] && !steps.skipped.includes(index)
    const next =
      steps.reopened !== null && steps.lines.includes(steps.reopened)
        ? steps.reopened
        : steps.lines.find(waits)
    if (next !== undefined) {
      return next
    }
    return sendingPick?.step ?? Math.max(0, decisions.length - 1)
  })()

  useLayoutEffect(() => {
    if (!focusNextStep.current) {
      return
    }
    focusNextStep.current = false
    stepsRef.current
      ?.querySelector<HTMLButtonElement>('[data-step-active="true"] button:not(:disabled)')
      ?.focus({ preventScroll: true })
  }, [openStep])

  const sentAnswers = sent.get(question.eventId)
  const activeLabel =
    sending || delivered ? (sendingPick?.label ?? sentAnswers?.[openStep] ?? null) : null
  const disabled = hostOffline || Boolean(askPending)

  const handleOpen = (): void => {
    onClose()
    onOpen()
  }

  const handlePick = (stepIndex: number, reply: BotItemQuickReply, keyboard: boolean): void => {
    if (disabled) {
      return
    }
    const decision = decisions[stepIndex]
    if (!decision) {
      return
    }
    if (multiQuestion && steps) {
      sentOnPick.current = false
      const over = steps.pick(stepIndex, reply.label)
      if (over) {
        toast.error(botItemHeldAnswersLimitNotice(t, over))
        return
      }
      const remainingOpen = steps.lines.some(
        (at) => at !== stepIndex && !steps.picks[at] && !steps.skipped.includes(at)
      )
      if (!remainingOpen) {
        if (sentOnPick.current) {
          answeredHere.current = question.eventId
          setSendingPick({ step: stepIndex, label: reply.label })
        } else {
          // Final pick stayed held (e.g. a composer draft names a line): open the item without
          // discarding the draft so the user can review or send there.
          handleOpen()
        }
      } else if (keyboard) {
        focusNextStep.current = true
      }
      return
    }
    const shape: BotItemQuestionShape = { body: question.gist ?? '', decisions }
    const text = botItemQuickReplyText(shape, decision, reply)
    const over = quick(text)
    if (over) {
      toast.error(botItemHeldAnswersLimitNotice(t, over))
      return
    }
    answeredHere.current = question.eventId
    setSendingPick({ step: 0, label: reply.label })
  }

  return { openStep, disabled, sending, activeLabel, stepsRef, handlePick, handleOpen }
}
