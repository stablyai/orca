// A waiting ask answered from its chat row: its context and one button per option. Presses go through
// the item's own pending comments, so the sidebar and every row of the ask share one send.
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { CircleAlert, Star } from 'lucide-react'
import type { BotRef } from '@/lib/bot-hosts'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { BotItemClampedText } from '@/components/bots/items/BotItemClampedText'
import { useBotItemPendingComments } from '@/components/bots/items/use-bot-item-pending-comments'
import { botItemQuickReplyText, type BotItemQuickReply } from '#shared/bots/items/bot-item-ask'
import {
  canRetryBotItemPendingComment,
  type BotItemPendingComment
} from '#shared/bots/items/bot-item-pending-comments'
import type { BotItemInlineAsk } from './bot-item-inline-ask'
import { rereadLiveItem } from './bot-item-live-cache'
import { useHasBotItemLiveReadFailed, useIsBotItemLiveReadFresh } from './bot-item-live-read'

type BotAskSend = {
  entry: BotItemPendingComment | null
  /** The shown ask may have been replaced: no answer until the item is read again. */
  held: boolean
  /** Held because that read failed. */
  unread: boolean
  readAgain: () => void
  pick: (reply: BotItemQuickReply) => void
  retry: () => void
  discard: () => void
}

function useBotAskSend(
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
    unread: useHasBotItemLiveReadFailed(bot, uid) && held,
    readAgain: () => rereadLiveItem(bot, uid),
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

/** Hands the keyboard to the row's own button when the control it is on goes away. */
function useFocusHandoff() {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const controls = ref.current
    const line = controls
      ?.closest('[data-bot-needs-you-row]')
      ?.querySelector<HTMLElement>('button[data-bot-needs-you]')
    return () => {
      if (controls?.contains(document.activeElement)) {
        line?.focus({ preventScroll: true })
      }
    }
  }, [])
  return ref
}

function AskProblem({
  message,
  children
}: {
  message: string
  children: ReactNode
}): React.JSX.Element {
  return (
    <div
      ref={useFocusHandoff()}
      className="flex flex-wrap items-center gap-1.5 text-xs text-chat-foreground-faint"
    >
      <span role="alert" className="flex items-center gap-1.5">
        <CircleAlert aria-hidden className="size-3.5 shrink-0 text-destructive" />
        {message}
      </span>
      {children}
    </div>
  )
}

export function NativeChatBotAskAnswer({
  bot,
  uid,
  ask,
  lastEventId
}: {
  bot: BotRef
  uid: string
  ask: BotItemInlineAsk
  lastEventId: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const send = useBotAskSend(bot, uid, ask, lastEventId)
  const { entry } = send
  const suggested = t('bots.items.ask.suggested', 'Suggested')
  return (
    <div ref={useFocusHandoff()} className="flex flex-col gap-1.5 ps-6">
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
            // Not `disabled`, which would drop the keyboard from the option just pressed.
            aria-disabled={entry !== null || send.held}
            className="h-auto min-h-6 max-w-full shrink whitespace-normal text-start aria-disabled:pointer-events-none"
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
        <AskProblem key="not-sent" message={t('bots.items.activity.notSent', 'Not sent.')}>
          {canRetryBotItemPendingComment(entry) ? (
            <Button type="button" variant="outline" size="xs" onClick={send.retry}>
              {t('bots.items.activity.retry', 'Retry')}
            </Button>
          ) : null}
          <Button type="button" variant="ghost-muted" size="xs" onClick={send.discard}>
            {t('bots.items.activity.discard', 'Discard')}
          </Button>
        </AskProblem>
      ) : entry ? (
        <p role="status" className="text-xs text-chat-foreground-faint">
          {t('bots.items.ask.sending', 'Sending…')}
        </p>
      ) : send.unread ? (
        <AskProblem
          key="unread"
          message={t(
            'components.native-chat.needsYou.unread',
            'Could not check if this question still waits.'
          )}
        >
          <Button type="button" variant="outline" size="xs" onClick={send.readAgain}>
            {t('bots.items.activity.retry', 'Retry')}
          </Button>
        </AskProblem>
      ) : null}
    </div>
  )
}
