// A waiting ask answered from its chat row: its context and one button per option. Presses go through
// the item's own pending comments, so the sidebar and every row of the ask share one send.
import { CircleAlert, Star } from 'lucide-react'
import type { BotRef } from '@/lib/bot-hosts'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { BotItemClampedText } from '@/components/bots/items/BotItemClampedText'
import { useBotItemPendingComments } from '@/components/bots/items/use-bot-item-pending-comments'
import {
  botItemQuickReplyText,
  type BotItemQuickReply
} from '../../../../../shared/bots/bot-item-ask'
import {
  canRetryBotItemPendingComment,
  type BotItemPendingComment
} from '../../../../../shared/bots/bot-item-pending-comments'
import type { BotItemInlineAsk } from './bot-item-inline-ask'
import { useBotAskTakenAnswer, useIsBotItemLiveReadFresh } from './bot-item-live-read'

export type BotAskSend = {
  entry: BotItemPendingComment | null
  /** The shown ask may have been replaced: no answer until the item is read again. */
  held: boolean
  /** The answer the host took, shown until the live read says so too. */
  answered: string | null
  pick: (reply: BotItemQuickReply) => void
  retry: () => void
  discard: () => void
}

export function useBotAskSend(
  bot: BotRef,
  uid: string,
  ask: BotItemInlineAsk,
  lastEventId: string | null
): BotAskSend {
  const pending = useBotItemPendingComments(bot, uid, null)
  const held = !useIsBotItemLiveReadFresh(bot, uid)
  // Sent here or from the item: either way it is this ask's answer.
  const entry = pending.shown.find((sent) => sent.origin === ask.askId) ?? null
  return {
    entry,
    held,
    answered: useBotAskTakenAnswer(bot, uid, ask.askId),
    pick: (reply) => {
      if (entry || held) {
        return
      }
      const text = botItemQuickReplyText(ask.shape, ask.shape.decisions[0]!, reply)
      pending.send(text, [], lastEventId, ask.askId, undefined, undefined, undefined, {
        askId: ask.askId,
        shape: ask.shape,
        answers: [text]
      })
    },
    retry: () => entry && pending.retry(entry.event.id),
    discard: () => entry && pending.discard(entry.event.id)
  }
}

export function NativeChatBotAskAnswer({
  ask,
  send
}: {
  ask: BotItemInlineAsk
  send: BotAskSend
}): React.JSX.Element {
  const t = useTranslate()
  const { entry } = send
  const suggested = t('bots.items.ask.suggested', 'Suggested')
  return (
    <div className="flex flex-col gap-1.5 ps-6">
      {ask.context ? (
        <BotItemClampedText
          text={ask.context}
          clampClassName="max-h-15"
          className="text-sm text-chat-foreground"
        />
      ) : null}
      <div role="group" aria-label={ask.question} className="flex flex-wrap gap-1.5">
        {ask.replies.map((reply) => (
          <Button
            key={reply.label}
            type="button"
            variant="outline"
            size="xs"
            disabled={entry !== null || send.held}
            className="h-auto min-h-6 max-w-full shrink whitespace-normal text-start"
            onClick={() => send.pick(reply)}
          >
            <span className="min-w-0 py-1 [overflow-wrap:anywhere]">
              <span className="block">{reply.label}</span>
              {reply.detail ? (
                <span className="block font-normal text-muted-foreground">{reply.detail}</span>
              ) : null}
            </span>
            {reply.recommended ? (
              <Star role="img" aria-label={suggested} className="fill-current text-theme-accent" />
            ) : null}
          </Button>
        ))}
      </div>
      {entry?.failed ? (
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-chat-foreground-faint">
          <span role="alert" className="flex items-center gap-1.5">
            <CircleAlert aria-hidden className="size-3.5 shrink-0 text-destructive" />
            {t('bots.items.activity.notSent', 'Not sent.')}
          </span>
          {canRetryBotItemPendingComment(entry) ? (
            <Button type="button" variant="outline" size="xs" onClick={send.retry}>
              {t('bots.items.activity.retry', 'Retry')}
            </Button>
          ) : null}
          <Button type="button" variant="ghost-muted" size="xs" onClick={send.discard}>
            {t('bots.items.activity.discard', 'Discard')}
          </Button>
        </div>
      ) : entry ? (
        <p role="status" className="text-xs text-chat-foreground-faint">
          {t('bots.items.ask.sending', 'Sending…')}
        </p>
      ) : null}
    </div>
  )
}
