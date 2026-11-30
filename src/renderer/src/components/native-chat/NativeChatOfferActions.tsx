// Each card keeps its own answer; Not now still tells the agent Dismiss. Answers go as card answers where the host takes them.
import { useContext, type ReactNode } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { updateBot, useCardBot } from '@/lib/bot-catalog'
import { callBotRpc } from '@/lib/bot-hosts'
import { BOTS_OFFER_ANSWER_RUNTIME_CAPABILITY } from '../../../../shared/bot-runtime-capabilities'
import { BOTS_DISABLED_CODE } from '../../../../shared/bots-switch'
import {
  answerBotOffer,
  answerBotOfferAgain,
  BOT_OFFER_DISMISS_ANSWER,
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

function mayHaveReachedHost(error: unknown): boolean {
  if (error instanceof RuntimeConnectionChangedBeforeSendError) {
    return false
  }
  return !(error instanceof RuntimeRpcCallError && REFUSED_BEFORE_SEND.has(error.code))
}

export type NativeChatOffer = {
  dismissed: boolean
  /** What the card's action was taken on, once it was: workspace ids, or import item indices. */
  sent: readonly string[] | null
  dismiss: () => void
  /** Tells the bot `text` as a card answer (typed on an older host), and keeps `chosen` as this card's answer. */
  send: (text: string, chosen: readonly string[]) => void
  /** Like `send`, for a further action on a card already answered: replaces its answer. */
  sendAgain: (text: string, chosen: readonly string[]) => void
  /** Like `send` (`again`: `sendAgain`), told by `tell` instead of a typed message, such as a hidden
   *  card answer; `tell` resolves false when it was refused. */
  answer: (tell: () => Promise<boolean>, chosen: readonly string[], again?: boolean) => void
}

export function useNativeChatOffer(botId: string, cardId: string): NativeChatOffer {
  const t = useTranslate()
  const view = useContext(NativeChatBotKickoffContext)
  const { bot, ref } = useCardBot(botId)
  const answer = bot?.offerAnswers?.find((entry) => entry.cardId === cardId)
  // Claimed on the host before the send, so a second window, device or press sends nothing; only a send the host
  // refused gives the claim back and leaves the card to press again.
  const answerOffer = async (
    update: Parameters<typeof answerBotOffer>[0],
    tell: () => Promise<boolean>,
    again = false
  ): Promise<void> => {
    // The card stays answered after a send that may have reached the bot, so it can't say try again.
    let kept = false
    const ops = {
      update: (offerAnswer: BotOfferAnswerUpdate) => updateBot(ref, { offerAnswer }),
      send: async () => {
        try {
          return await tell()
        } catch (error) {
          kept = mayHaveReachedHost(error)
          throw error
        }
      },
      deliveryUnknown: mayHaveReachedHost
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
          t('components.native-chat.offerCard.notSent', "Couldn't send that to the bot. Try again.")
      )
    }
  }
  const typed = (text: string) => async (): Promise<boolean> => (await view?.send(text)) === true
  // Typed follows the follow-up setting and can steer a running turn; a card answer always waits for it.
  const sessionId = view?.sessionId
  const asCardAnswer = !!sessionId && botHostTakes(ref, BOTS_OFFER_ANSWER_RUNTIME_CAPABILITY)
  const told = (text: string) =>
    asCardAnswer
      ? async (): Promise<boolean> =>
          (
            await callBotRpc<{ sent: boolean }>(ref, 'bots.offer.answer', {
              botId,
              sessionId,
              text
            })
          ).sent
      : typed(text)
  const dismissed = asCardAnswer
    ? told(BOT_OFFER_DISMISS_ANSWER)
    : typed(t('components.native-chat.offerCard.dismiss', 'Dismiss'))
  return {
    dismissed: answer?.dismissed === true,
    sent: answer?.sent?.chosen ?? null,
    dismiss: () => void answerOffer({ cardId, dismissed: true }, dismissed),
    send: (text, chosen) => void answerOffer({ cardId, sent: { chosen: [...chosen] } }, told(text)),
    sendAgain: (text, chosen) =>
      void answerOffer({ cardId, sent: { chosen: [...chosen] } }, told(text), true),
    answer: (tell, chosen, again) =>
      void answerOffer({ cardId, sent: { chosen: [...chosen] } }, tell, again)
  }
}

/** The card's action bar: Not now until pressed, then its own action until it's done. A done card has
 *  no bar; it says so in its state. */
export function NativeChatOfferActions({
  offer,
  start,
  children
}: {
  offer: Pick<NativeChatOffer, 'dismissed' | 'dismiss'>
  /** Quiet controls on the left, such as Edit. */
  start?: ReactNode
  children: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <NativeChatCardActions start={start}>
      {offer.dismissed ? null : (
        <Button type="button" variant="outline" size="sm" onClick={offer.dismiss}>
          {t('components.native-chat.offerCard.notNow', 'Not now')}
        </Button>
      )}
      {children}
    </NativeChatCardActions>
  )
}
