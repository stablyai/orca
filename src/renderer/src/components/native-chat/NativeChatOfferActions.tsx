// Each card keeps its own answer; Not now still tells the agent Dismiss. Answers go as card answers where the host takes them.
import { useContext, useRef, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { refreshBotHost, updateBot, useCardBot } from '@/lib/bot-catalog'
import { callBotRpc, type BotOnHost } from '@/lib/bot-hosts'
import {
  BOTS_OFFER_ANSWER_CLAIM_RUNTIME_CAPABILITY,
  BOTS_OFFER_ANSWER_RUNTIME_CAPABILITY
} from '../../../../shared/bot-runtime-capabilities'
import { BOTS_DISABLED_CODE } from '../../../../shared/bots-switch'
import { RUNTIME_IDLE_STOPPED_ERROR_CODE } from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-idle-stop-signal'
import { RUNTIME_RPC_QUEUE_OVERLOAD_CODE } from '../../../../shared/remote-runtime/rpc/runtime-rpc-call-queue'
import {
  answerBotOffer,
  answerBotOfferAgain,
  BOT_OFFER_DISMISS_ANSWER,
  type BotOfferAnswerClaim,
  type BotOfferAnswerUpdate
} from '../../../../shared/bots/bot-offer-answers'
import {
  RuntimeConnectionChangedBeforeSendError,
  RuntimeRpcCallError
} from '@/runtime/rpc/calls/runtime-rpc-result'
import { botHostTakes } from '../bots/bot-host-capability'
import { botErrorMessage } from '../bots/bot-presentation'
import { NativeChatCardActions } from './NativeChatCardFrame'
import { NativeChatBotKickoffContext } from './native-chat-bot-kickoff-view'

// The host refuses these before it tells the bot; any other failure may have reached it.
const REFUSED_BEFORE_SEND = new Set([
  'invalid_argument',
  'forbidden',
  'method_not_found',
  BOTS_DISABLED_CODE,
  'runtime_environment_changed'
])

// The transport refuses these undispatched: a host fenced by its idle stop (after its one resend, if the user woke
// it), or a full call queue. Desktop answers them as a failure with this code; web throws an error carrying it.
const NEVER_DISPATCHED = new Set([RUNTIME_IDLE_STOPPED_ERROR_CODE, RUNTIME_RPC_QUEUE_OVERLOAD_CODE])

// Card answers whose call failed before it left this window, such as a paired host's compatibility check.
const failedBeforeSend = new WeakSet<object>()

function mayHaveReachedHost(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return true
  }
  if (error instanceof RuntimeConnectionChangedBeforeSendError || failedBeforeSend.has(error)) {
    return false
  }
  if (error instanceof RuntimeRpcCallError && REFUSED_BEFORE_SEND.has(error.code)) {
    return false
  }
  return !('code' in error && typeof error.code === 'string' && NEVER_DISPATCHED.has(error.code))
}

type AtomicOfferAnswerResult = {
  sent: boolean
  alreadyAnswered?: boolean
}

async function callOfferAnswerRpc<T>(bot: BotOnHost, method: string, params: unknown): Promise<T> {
  let sending = false
  try {
    return await callBotRpc<T>(bot, method, params, {
      beforeSend: () => {
        sending = true
      }
    })
  } catch (error) {
    if (!sending && typeof error === 'object' && error !== null) {
      failedBeforeSend.add(error)
    }
    throw error
  }
}

/** Tells the bot's host a card answer by `method`; resolves its `sent`. A failure before the call left this
 *  window never reached the host, so it gives the card back. */
export async function callOfferAnswer(
  bot: BotOnHost,
  method: string,
  params: unknown
): Promise<boolean> {
  const answered = await callOfferAnswerRpc<{ sent: boolean }>(bot, method, params)
  return answered.sent
}

export type NativeChatOffer = {
  dismissed: boolean
  /** What the card's action was taken on, once it was: workspace ids, or import item indices. */
  sent: readonly string[] | null
  /** An answer press on this card is still in flight. */
  pending: boolean
  dismiss: () => void
  /** Tells the bot `text` as a card answer (typed on an older host), and keeps `chosen` as this card's answer. */
  send: (text: string, chosen: readonly string[]) => void
  /** Like `send`, for a further action on a card already answered: replaces its answer. */
  sendAgain: (text: string, chosen: readonly string[]) => void
  /** Like `send` (`again`: `sendAgain`), told by `tell` instead of a typed message, such as a hidden
   *  card answer; `tell` resolves false when it was refused. */
  answer: (tell: () => Promise<boolean>, chosen: readonly string[], again?: boolean) => void
}

async function withOfferAnswerCleanup(
  work: () => Promise<void>,
  cleanup: () => void
): Promise<void> {
  try {
    await work()
  } finally {
    cleanup()
  }
}

export function useNativeChatOffer(botId: string, cardId: string): NativeChatOffer {
  const t = useTranslate()
  const view = useContext(NativeChatBotKickoffContext)
  const { bot, ref } = useCardBot(botId)
  const pendingFieldsRef = useRef<Set<'dismissed' | 'sent'>>(new Set())
  const [pendingCount, setPendingCount] = useState(0)
  const answer = bot?.offerAnswers?.find((entry) => entry.cardId === cardId)
  const sessionId = view?.sessionId
  const asCardAnswer = !!sessionId && botHostTakes(ref, BOTS_OFFER_ANSWER_RUNTIME_CAPABILITY)
  const asAtomicCardAnswer =
    asCardAnswer && botHostTakes(ref, BOTS_OFFER_ANSWER_CLAIM_RUNTIME_CAPABILITY)
  // Claimed on the host before the send, so a second window, device or press sends nothing; only a send the host
  // refused gives the claim back and leaves the card to press again.
  const answerOffer = async (
    update: Parameters<typeof answerBotOffer>[0],
    tell: () => Promise<boolean>,
    again = false,
    atomicText?: string
  ): Promise<void> => {
    const field: 'dismissed' | 'sent' = update.sent ? 'sent' : 'dismissed'
    // Suppress duplicate clicks on the same first-answer field; distinct `again=true` follow-ups stay allowed.
    if (!again) {
      if (pendingFieldsRef.current.has(field)) {
        return
      }
      pendingFieldsRef.current.add(field)
    }
    setPendingCount((count) => count + 1)
    await withOfferAnswerCleanup(
      async () => {
        if (asAtomicCardAnswer && atomicText !== undefined) {
          const offerAnswer: BotOfferAnswerClaim =
            again && update.sent ? { cardId, sent: update.sent } : { ...update, claim: true }
          try {
            const result = await callOfferAnswerRpc<AtomicOfferAnswerResult>(
              ref,
              'bots.offer.answer',
              { botId, sessionId, text: atomicText, offerAnswer }
            )
            // Refresh the host list instead of publishing a reply snapshot that could lag behind concurrent edits.
            await refreshBotHost(ref.hostId).catch(() => undefined)
            if (!result.alreadyAnswered && !result.sent) {
              toast.error(
                view?.sendBlockedReason() ??
                  t(
                    'components.native-chat.offerCard.notSent',
                    "Couldn't send that to the bot. Try again."
                  )
              )
            }
          } catch (error: unknown) {
            toast.error(
              mayHaveReachedHost(error)
                ? t(
                    'components.native-chat.offerCard.maybeSent',
                    "Couldn't confirm the bot got this, but it may already have it."
                  )
                : botErrorMessage(error)
            )
          }
          return
        }
        // The card stays answered after a send that may have reached the bot, so it can't say try again.
        let kept = false
        const ops = {
          update: (offerAnswer: BotOfferAnswerUpdate) => updateBot(ref, { offerAnswer }),
          send: tell,
          // Asked only when the send threw.
          deliveryUnknown: (error: unknown) => {
            kept = mayHaveReachedHost(error)
            return kept
          }
        }
        const outcome = await (
          again && update.sent
            ? answerBotOfferAgain({ cardId, sent: update.sent }, answer?.sent, ops)
            : answerBotOffer(update, ops)
        ).catch((error: unknown) => {
          toast.error(
            kept
              ? t(
                  'components.native-chat.offerCard.maybeSent',
                  "Couldn't confirm the bot got this, but it may already have it."
                )
              : botErrorMessage(error)
          )
          return null
        })
        if (outcome === 'refused') {
          toast.error(
            view?.sendBlockedReason() ??
              t(
                'components.native-chat.offerCard.notSent',
                "Couldn't send that to the bot. Try again."
              )
          )
        }
      },
      () => {
        if (!again) {
          pendingFieldsRef.current.delete(field)
        }
        setPendingCount((count) => count - 1)
      }
    )
  }
  const typed = (text: string) => async (): Promise<boolean> => (await view?.send(text)) === true
  // Typed follows the follow-up setting and can steer a running turn; a card answer always waits for it.
  const told = (text: string) =>
    asCardAnswer
      ? () => callOfferAnswer(ref, 'bots.offer.answer', { botId, sessionId, text })
      : typed(text)
  const dismissedText = asCardAnswer
    ? BOT_OFFER_DISMISS_ANSWER
    : t('components.native-chat.offerCard.dismiss', 'Dismiss')
  const dismissed = asCardAnswer ? told(BOT_OFFER_DISMISS_ANSWER) : typed(dismissedText)
  return {
    dismissed: answer?.dismissed === true,
    sent: answer?.sent?.chosen ?? null,
    pending: pendingCount > 0,
    dismiss: () => void answerOffer({ cardId, dismissed: true }, dismissed, false, dismissedText),
    send: (text, chosen) =>
      void answerOffer({ cardId, sent: { chosen: [...chosen] } }, told(text), false, text),
    sendAgain: (text, chosen) =>
      void answerOffer({ cardId, sent: { chosen: [...chosen] } }, told(text), true, text),
    answer: (tell, chosen, again) =>
      void answerOffer({ cardId, sent: { chosen: [...chosen] } }, tell, again)
  }
}

/** The card's action bar: Not now until pressed, then its own action until it's done. A done card has
 *  no bar; it says so in its state. */
export function NativeChatOfferActions({
  offer,
  disabled,
  start,
  children
}: {
  offer: Pick<NativeChatOffer, 'dismissed' | 'dismiss'> & { pending?: boolean }
  disabled?: boolean
  /** Quiet controls on the left, such as Edit. */
  start?: ReactNode
  children: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <NativeChatCardActions start={start}>
      {offer.dismissed ? null : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={offer.pending === true || disabled === true}
          onClick={offer.dismiss}
        >
          {t('components.native-chat.offerCard.notNow', 'Not now')}
        </Button>
      )}
      {children}
    </NativeChatCardActions>
  )
}
