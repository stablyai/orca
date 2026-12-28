import { useRef } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { BotItemNeedsYouTag } from '@/components/bots/items/comments/BotItemCommentCard'
import { BotItemMarkdown } from '@/components/bots/items/BotItemMarkdown'
import { botItemOtherDraftsScope } from '@/components/bots/items/questions/bot-item-other-drafts'
import { BotItemPendingNotice } from '@/components/bots/items/comments/BotItemPendingNotice'
import { BotItemQuestionLines } from '@/components/bots/items/questions/BotItemQuestionLines'
import {
  botItemCommentDraftScope,
  botItemReplyTargetDrafts
} from '@/components/bots/items/comments/bot-item-comment-draft'
import {
  botItemHeldAnswersScope,
  returnBotItemHeldAnswer
} from '@/components/bots/items/questions/bot-item-held-answers'
import { useBotItemOffline } from '@/components/bots/items/bot-item-offline-context'
import { openBotItem } from '@/components/bots/items/opening/bot-item-open'
import { useBotItemAttachSession } from '@/components/bots/items/comments/use-bot-item-attach-session'
import { useBotItemPendingComments } from '@/components/bots/items/comments/use-bot-item-pending-comments'
import { useBotItemQuestionSteps } from '@/components/bots/items/questions/use-bot-item-question-steps'
import { useBotItemView } from '@/components/bots/items/use-bot-item-view'
import { useReadBackToBotItemQuestion } from '@/components/bots/items/use-read-back-to-bot-item-question'
import type { Bot } from '#shared/bot-types'
import type { BotItem } from '#shared/bots/items/bot-items'
import { botItemHeldAnswer, type BotItemHeldAnswer } from '#shared/bots/items/bot-item-held-answers'
import {
  botItemQuestionPairing,
  botItemWaitingAsk
} from '#shared/bots/items/bot-item-question-answers'
import { botItemPendingCommentNotice } from '#shared/bots/items/bot-item-pending-comment-row'
import { startBotItemReplyDraft } from '#shared/bots/items/bot-item-reply-target'
import { NativeChatCardFrame } from '../NativeChatCardFrame'

/** One item's open question in the pinned dock: the item view's own question lines, answered the same
 *  way. Words that need the comment box (a question with no replies, or an edited reply) go to the
 *  item's box and open it. */
export function NativeChatPinnedBotQuestion({
  bot,
  listed,
  stepper
}: {
  bot: Bot
  /** The item as the bot's list has it, shown until its Activity is read. */
  listed: BotItem
  stepper?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const offline = useBotItemOffline()
  const view = useBotItemView(bot, listed.uid, listed)
  const item = view.item ?? listed
  useReadBackToBotItemQuestion(view, item.waitingAsk ?? item.question?.eventId)
  const attachSession = useBotItemAttachSession(bot, item)
  const pending = useBotItemPendingComments(bot, item.uid, view.events, attachSession)
  const card = useRef<HTMLDivElement>(null)
  // A send or Discard removes its button, and the item's card, open beside the chat, takes focus left on <body>.
  const keepFocus = (): void => {
    if (card.current?.contains(document.activeElement)) {
      card.current.focus({ preventScroll: true })
    }
  }
  const sendComment: Parameters<typeof useBotItemQuestionSteps>[3] = (
    text,
    paths = [],
    ...rest
  ) => {
    keepFocus()
    pending.send(text, paths, view.events.at(-1)?.id ?? item.lastEventId, ...rest)
  }
  const send = useLatestHandler(sendComment)
  const { steps, sent, quick, answerNone, answerWaiting, replyMark } = useBotItemQuestionSteps(
    bot,
    item,
    view.events,
    send,
    pending.shown,
    view.eventsRead,
    false
  )
  const open = (): void => openBotItem(bot, item.uid)
  // As the item view's own box does for these, with the words appended: its draft isn't in view here.
  const toBox = (answer: BotItemHeldAnswer | null, plain?: boolean): boolean => {
    const bind = plain ? answerNone : answerWaiting
    bind()
    const mark = plain ? replyMark.hide : replyMark.show
    mark()
    const scope = botItemCommentDraftScope(bot, item.uid)
    let saved = true
    if (answer) {
      saved = returnBotItemHeldAnswer(scope, answer)
      startBotItemReplyDraft(botItemReplyTargetDrafts, scope)
    }
    open()
    return saved
  }
  const asked = botItemWaitingAsk(item, view.events)
  const eventId = listed.question?.eventId ?? ''
  // Once answered, its lines read "Question → answer" until the list drops the item.
  const paired = asked ?? botItemQuestionPairing(item, view.events).questions.get(eventId)
  const askId = asked?.askId ?? eventId
  const shape = paired?.shape ?? { body: '', decisions: listed.question?.decisions ?? [] }
  // The pinned card has no pending comment row, so it says Sending… or Not sent for this ask itself.
  const answering = pending.shown.filter((entry) => entry.intent?.askId === askId)
  const unconfirmed = answering.find((entry) => entry.failed) ?? answering.at(-1)
  return (
    <div ref={card} tabIndex={-1} className="outline-none">
      <NativeChatCardFrame
        label={item.title}
        heading={
          <>
            <BotItemNeedsYouTag className="mr-1.5" />
            {item.title}
          </>
        }
        trailing={
          <>
            {stepper}
            <Button type="button" size="xs" variant="outline" onClick={open}>
              {t('bots.needs.open', 'Open')}
            </Button>
          </>
        }
      >
        {shape.body.trim() ? (
          <BotItemMarkdown text={shape.body} className="mt-2 line-clamp-3 text-muted-foreground" />
        ) : null}
        {/* Number keys pick a reply here; the chat would otherwise type them into the message box. */}
        <div className="mt-2" data-native-chat-typing-redirect-ignore="true">
          <BotItemQuestionLines
            // The body is drawn clamped above, so the lines draw none.
            shape={{ ...shape, body: '' }}
            askId={askId}
            heldScope={
              shape.decisions.length > 1 ? botItemHeldAnswersScope(bot, item.uid, askId) : undefined
            }
            // Until the Activity is read the question shows, with nothing to press yet.
            waiting={Boolean(asked) || !paired}
            answers={paired?.answers}
            byOrder={paired?.byOrder}
            ended={paired?.ended}
            actions={
              asked
                ? {
                    send: quick,
                    sendDisabled: offline,
                    edit: (text) => void toBox(botItemHeldAnswer(text)),
                    restore: toBox,
                    type: (words) => void toBox(words ? botItemHeldAnswer(words) : null),
                    steps,
                    sent,
                    otherDraftsScope: (id) => botItemOtherDraftsScope(bot, item.uid, id)
                  }
                : undefined
            }
          />
        </div>
        {unconfirmed ? (
          <BotItemPendingNotice
            notice={botItemPendingCommentNotice(unconfirmed)}
            onRetry={() => {
              keepFocus()
              pending.retry(unconfirmed.event.id)
            }}
            onDiscard={() => {
              keepFocus()
              pending.discard(unconfirmed.event.id)
            }}
            offline={offline}
          />
        ) : null}
      </NativeChatCardFrame>
    </div>
  )
}
