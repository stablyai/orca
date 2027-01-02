// The Needs you ask waiting in this chat: its question and quick replies drawn at the end of the
// transcript, answered through the item page's own send path. The list read finds the chat's asks;
// each card follows its item view so an answer here or elsewhere removes it.
import { useEffect, useMemo, useRef } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { useBotForChat } from '@/lib/bots/workspaces/bot-workspace'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { openBotItemInHome } from '@/components/bots/items/opening/bot-item-open'
import { useBotNeedsYouItems } from '@/components/bots/hosts/use-bot-needs-you-items'
import { BotItemMarkdown } from '@/components/bots/items/BotItemMarkdown'
import { BotItemCommentImages } from '@/components/bots/items/comments/BotItemCommentImages'
import {
  BotItemAnswerLine,
  BotItemQuestionStep
} from '@/components/bots/items/questions/BotItemQuestionStep'
import {
  BOT_ITEM_OPEN_QUESTION_BLOCK,
  BOT_ITEM_OPEN_QUESTION_TEXT,
  BotItemQuickReplyRows
} from '@/components/bots/items/questions/BotItemQuickReplyRows'
import { BotItemQuickReplyOtherField } from '@/components/bots/items/questions/BotItemQuickReplyOtherField'
import { useBotItemOtherDictation } from '@/components/bots/items/questions/use-bot-item-other-dictation'
import { useBotItemQuestionSteps } from '@/components/bots/items/questions/use-bot-item-question-steps'
import { botItemProseAnswerSend } from '@/components/bots/items/questions/bot-item-answer-sent'
import {
  BotItemOfflineContext,
  useBotItemOffline
} from '@/components/bots/items/bot-item-offline-context'
import type { BotItemQuickReplyActions } from '@/components/bots/items/questions/use-bot-item-question-steps'
import { botItemHeldAnswersLimitNotice } from '@/components/bots/items/questions/bot-item-held-answers'
import {
  botItemOtherDraftsScope,
  useBotItemLineDrafts
} from '@/components/bots/items/questions/bot-item-other-drafts'
import { useBotItemPendingComments } from '@/components/bots/items/comments/use-bot-item-pending-comments'
import { useBotItemView, type BotItemViewRead } from '@/components/bots/items/use-bot-item-view'
import type { Bot } from '#shared/bot-types'
import type { BotItem } from '#shared/bots/items/bot-items'
import {
  botItemQuestionShape,
  botItemLineNeedsItemPage,
  botItemQuickReplyText,
  botItemSplitMultiAnswer,
  type BotItemDecision,
  type BotItemQuestionShape
} from '#shared/bots/items/bot-item-ask'
import {
  botItemChatAskHistory,
  botItemChatAskNeedsEarlier,
  botItemChatQuestions,
  botItemQuestionEvent,
  type BotItemQuestion
} from '#shared/bots/items/bot-item-question-view'
import { botItemAnswerDraftShape } from '#shared/bots/items/bot-item-question-line-records'
import {
  botItemHostWaitingAsk,
  botItemWaitingAsk
} from '#shared/bots/items/bot-item-question-answers'
import { botItemAnswer } from '#shared/bots/items/bot-item-answer-lines'
import { botItemHeldAnswerStored } from '#shared/bots/items/bot-item-held-answers'
import { NativeChatCardFrame } from '../NativeChatCardFrame'

const NO_CHECKS: ReadonlySet<string> = new Set()

type LineDrafts = ReturnType<typeof useBotItemLineDrafts>

function FreeAnswerField({
  value,
  onChange,
  onSend,
  disabled
}: {
  value: string
  onChange: (words: string) => void
  onSend: () => void
  disabled: boolean
}): React.JSX.Element {
  const rowRef = useRef<HTMLDivElement | null>(null)
  const fieldRef = useRef<HTMLTextAreaElement | null>(null)
  const dictation = useBotItemOtherDictation({
    rowRef,
    fieldRef,
    value,
    onChange,
    active: true
  })
  return (
    <BotItemQuickReplyOtherField
      rowRef={rowRef}
      fieldRef={fieldRef}
      keyLabel="1"
      value={value}
      onChange={onChange}
      dictation={dictation}
      multi={false}
      sendDisabled={disabled}
      onSend={onSend}
      onSendToBox={onSend}
    />
  )
}

function FreeAnswerBlock({
  value,
  onChange,
  onSend,
  disabled
}: {
  value: string
  onChange: (words: string) => void
  onSend: () => void
  disabled: boolean
}): React.JSX.Element {
  return (
    <div className={BOT_ITEM_OPEN_QUESTION_BLOCK}>
      <FreeAnswerField value={value} onChange={onChange} onSend={onSend} disabled={disabled} />
    </div>
  )
}

function SingleDecision({
  shape,
  decision,
  answered,
  sentAnswer,
  blocked,
  typed,
  sendQuick
}: {
  shape: BotItemQuestionShape
  decision: BotItemDecision
  answered: string | null
  sentAnswer: string | undefined
  blocked: boolean
  typed: LineDrafts
  sendQuick: (words: string) => boolean
}): React.JSX.Element {
  return (
    <div key={decision.question}>
      <div className={BOT_ITEM_OPEN_QUESTION_TEXT}>
        <BotItemMarkdown text={decision.question} />
      </div>
      {answered ? (
        <BotItemAnswerLine question={decision.question} words={answered} />
      ) : decision.replies.length > 0 ? (
        <BotItemQuickReplyRows
          question={decision.question}
          quickReplies={decision.replies}
          multi={decision.multi === true}
          sendDisabled={blocked}
          onPick={(reply, edit) => {
            const text = botItemQuickReplyText(shape, decision, reply)
            if (edit) {
              typed.setDraft(0, text)
            } else if (sendQuick(text)) {
              typed.dropLine(0)
            }
          }}
          onOther={(words) => {
            const accepted = sendQuick(words)
            if (accepted) {
              typed.dropLine(0)
            }
            return accepted
          }}
          onAnswerInBox={(words) => {
            if (!decision.multi) {
              typed.setDraft(0, words)
              return
            }
            const split = botItemSplitMultiAnswer(decision.replies, words)
            typed.setChecks(0, () => (split.labels.size > 0 ? split.labels : undefined))
            typed.setDraft(0, split.other)
          }}
          current={sentAnswer}
          checked={typed.checks[0] ?? NO_CHECKS}
          onCheckedChange={(update) =>
            typed.setChecks(0, (previous) => {
              const next = update(previous ?? NO_CHECKS)
              return next.size > 0 ? next : undefined
            })
          }
          other={typed.drafts[0] ?? ''}
          onOtherChange={(words) => typed.setDraft(0, words)}
        />
      ) : (
        <FreeAnswerBlock
          value={typed.drafts[0] ?? ''}
          onChange={(words) => typed.setDraft(0, words)}
          onSend={() => {
            const words = (typed.drafts[0] ?? '').trim()
            if (words && sendQuick(words)) {
              typed.dropLine(0)
            }
          }}
          disabled={blocked}
        />
      )}
    </div>
  )
}

function NeedsYouAskBody({
  bot,
  item,
  question,
  view
}: {
  bot: Bot
  item: BotItem
  question: BotItemQuestion
  view: BotItemViewRead
}): React.JSX.Element {
  const t = useTranslate()
  const offline = useBotItemOffline()
  const live = view.item ?? item
  const event = useMemo(() => botItemQuestionEvent(item, question), [item, question])
  const shape = useMemo(() => botItemQuestionShape(event.data), [event])
  const loadedEvents = view.events
  const history = useMemo(
    () => botItemChatAskHistory(loadedEvents, question, event),
    [loadedEvents, question, event]
  )
  const events = history.events
  const canLoadEarlier = view.hasEarlier && !view.earlierFailed
  const needsEarlier = botItemChatAskNeedsEarlier(
    loadedEvents,
    question,
    view.eventsRead,
    canLoadEarlier
  )
  const loadEarlier = view.loadEarlier
  useEffect(() => {
    if (needsEarlier) {
      loadEarlier()
    }
  }, [needsEarlier, loadEarlier, loadedEvents])
  const pending = useBotItemPendingComments(bot, item.uid, events)
  const sendLatest = useLatestHandler(((text, paths = [], ...rest) => {
    pending.send(text, paths, live.lastEventId, ...rest)
  }) satisfies Parameters<typeof useBotItemQuestionSteps>[3])
  const { steps, sent, quick } = useBotItemQuestionSteps(
    bot,
    live,
    events,
    sendLatest,
    pending.shown,
    view.eventsRead
  )
  const draftShape = useMemo(() => botItemAnswerDraftShape(shape), [shape])
  const typed = useBotItemLineDrafts(
    botItemOtherDraftsScope(bot, item.uid, question.eventId),
    draftShape
  )
  const askEntries = pending.shown.filter(
    (entry) => entry.intent?.askId === question.eventId || entry.origin === question.eventId
  )
  const failedEntry = askEntries.find((entry) => entry.failed)
  const inFlight = askEntries.some((entry) => !entry.failed && entry.eventId === null)
  const blocked = offline || inFlight || Boolean(failedEntry)
  const sentAnswers = sent.get(question.eventId)
  const decisions = shape.decisions
  const waiting = botItemWaitingAsk(live, events)
  const answered = decisions.map((_, index) => {
    if (sentAnswers?.[index]) {
      return sentAnswers[index]
    }
    const reply = waiting?.answers[index]
    return reply ? (botItemAnswer(shape, index, reply.data)?.words ?? null) : null
  })
  const sendQuick = (words: string): boolean => {
    if (blocked) {
      return false
    }
    const over = quick(words)
    if (over) {
      toast.error(botItemHeldAnswersLimitNotice(t, over))
      return false
    }
    return true
  }
  const shownIndex = steps
    ? steps.reopened !== null && steps.lines.includes(steps.reopened)
      ? steps.reopened
      : steps.lines.find((index) => !steps.picks[index] && !steps.skipped.includes(index))
    : undefined
  const actions: BotItemQuickReplyActions = {
    send: quick,
    sendDisabled: blocked,
    edit: (text) => {
      if (shownIndex !== undefined) {
        typed.setDraft(shownIndex, text)
      }
    },
    restore: (answer) => {
      if (botItemHeldAnswerStored(steps?.picks ?? [], answer)) {
        openBotItemInHome(item.uid, item.owner.botId)
      }
      return false
    },
    type: (words) => {
      if (shownIndex === undefined) {
        return
      }
      if (botItemLineNeedsItemPage(shape, shownIndex)) {
        openBotItemInHome(item.uid, item.owner.botId)
        return
      }
      typed.setDraft(shownIndex, words ?? '')
    },
    steps,
    sent,
    otherDraftsScope: (askId) => botItemOtherDraftsScope(bot, item.uid, askId)
  }
  const sendFreeAnswer = (): void => {
    const words = (typed.drafts[0] ?? '').trim()
    if (!words || blocked) {
      return
    }
    const over = botItemProseAnswerSend(sendLatest, question, shape, words)
    if (over) {
      toast.error(botItemHeldAnswersLimitNotice(t, over))
      return
    }
    typed.dropLine(0)
  }
  return (
    <NativeChatCardFrame
      label={`${t('components.native-chat.needsYou.tag', 'Needs you')}: ${item.title}`}
      heading={
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <span aria-hidden className="size-2 shrink-0 rounded-full bg-agent-question" />
          <span className="shrink-0 font-medium text-agent-question-text dark:text-agent-question">
            {t('components.native-chat.needsYou.tag', 'Needs you')}
          </span>
          <span aria-hidden className="shrink-0">
            ·
          </span>
          <button
            type="button"
            title={item.title}
            className="min-w-0 truncate rounded-sm text-left text-chat-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => openBotItemInHome(item.uid, item.owner.botId)}
          >
            {item.title}
          </button>
        </span>
      }
    >
      <div className="mt-2 flex flex-col gap-2">
        {shape.body.trim() ? <BotItemMarkdown text={shape.body} /> : null}
        {question.images?.length ? <BotItemCommentImages images={question.images} inChat /> : null}
        {history.state === 'waiting' ? (
          view.eventsRead && !canLoadEarlier ? (
            <button
              type="button"
              className="self-start rounded-sm text-left text-xs text-muted-foreground underline outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => openBotItemInHome(item.uid, item.owner.botId)}
            >
              {t('components.native-chat.needsYou.openToAnswer', 'Open the item to answer')}
            </button>
          ) : (
            <p className="text-xs text-muted-foreground">
              {t(
                'components.native-chat.needsYou.loadingQuestion',
                'Loading the rest of the question…'
              )}
            </p>
          )
        ) : decisions.length === 0 ? (
          <FreeAnswerBlock
            value={typed.drafts[0] ?? ''}
            onChange={(words) => typed.setDraft(0, words)}
            onSend={sendFreeAnswer}
            disabled={blocked}
          />
        ) : decisions.length === 1 ? (
          <SingleDecision
            shape={shape}
            decision={decisions[0]!}
            answered={answered[0] ?? null}
            sentAnswer={sentAnswers?.[0] ?? undefined}
            blocked={blocked}
            typed={typed}
            sendQuick={sendQuick}
          />
        ) : decisions.length > 1 && steps ? (
          <div data-bot-item-question="waiting">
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
        ) : null}
        {failedEntry ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span>
              {t('components.native-chat.needsYou.sendFailed', 'Could not send your answer.')}
            </span>
            <button
              type="button"
              className="rounded-sm underline outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => pending.retry(failedEntry.event.id)}
            >
              {t('components.native-chat.needsYou.retry', 'Retry')}
            </button>
            <button
              type="button"
              className="rounded-sm underline outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => pending.discard(failedEntry.event.id)}
            >
              {t('components.native-chat.needsYou.discard', 'Discard')}
            </button>
          </div>
        ) : null}
      </div>
    </NativeChatCardFrame>
  )
}

function NeedsYouAskCard({
  bot,
  item,
  question
}: {
  bot: Bot
  item: BotItem
  question: BotItemQuestion
}): React.JSX.Element | null {
  const view = useBotItemView(bot, item.uid, item)
  const offline = useBotHostOffline(bot.hostId)
  const live = view.item
  if (
    view.deleted ||
    (live && (live.status !== 'needs_you' || botItemHostWaitingAsk(live) !== question.eventId))
  ) {
    return null
  }
  return (
    <BotItemOfflineContext.Provider value={offline}>
      <NeedsYouAskBody bot={bot} item={item} question={question} view={view} />
    </BotItemOfflineContext.Provider>
  )
}

export function NativeChatNeedsYouAskCard(): React.JSX.Element | null {
  const owner = useNativeChatVisualOwner()
  const bot = useBotForChat(owner)
  const { read } = useBotNeedsYouItems(bot)
  const asks = useMemo(
    () => botItemChatQuestions(read?.items ?? [], owner?.sessionId),
    [read, owner?.sessionId]
  )
  if (!bot || asks.length === 0) {
    return null
  }
  return (
    <div className="flex flex-col gap-2" data-native-chat-needs-you-ask="">
      {asks.map(({ item, question }) => (
        <NeedsYouAskCard
          key={`${item.uid}:${question.eventId}`}
          bot={bot}
          item={item}
          question={question}
        />
      ))}
    </div>
  )
}
