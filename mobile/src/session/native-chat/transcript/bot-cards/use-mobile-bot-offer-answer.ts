// An offer card's answer, kept on its bot as on the desktop: Not now or
// the card's own action, claimed on the host first so a second device or press sends nothing.
import { useContext, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { BOTS_OFFER_ANSWER_RUNTIME_CAPABILITY } from '../../../../../../src/shared/bot-runtime-capabilities'
import {
  answerBotOffer,
  BOT_OFFER_DISMISS_ANSWER,
  type BotOfferAnswer
} from '../../../../../../src/shared/bots/requests/bot-offer-answers'
import type { ConnectorOfferSource } from '../../../../../../src/shared/bots/connectors/bot-connector-offer-sources'
import { errorMessage } from '../../../../../../src/shared/errors/error-message'
import { botUpdate } from '../../../../bots/core/bot-sheet-operations'
import { publishHostBot, useHostBotById } from '../../../../bots/core/host-bot-store'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { isRpcDeliveryUnknown } from '../../../../transport/rpc/rpc-delivery-ambiguity'
import { useRouteCapability } from '../../../../worktree/execution-hosts/use-route-capability'
import {
  MobileBotCardSendContext,
  mobileBotOfferTell,
  useMobileBotCardHost
} from './mobile-bot-card-host'
import { botOfferAnswerSend } from './mobile-bot-card-operations'

export type MobileBotOfferAnswer = {
  /** The bot is read, so its answers are known; until then the card's actions wait. */
  ready: boolean
  dismissed: boolean
  /** What the card's action was taken on, once it was: workspace ids, or import item indices. */
  sent: readonly string[] | null
  error: string | null
  clearError: () => void
  dismiss: () => void
  /** Tells the bot `text` as a card answer (typed on an older host), and keeps `chosen` as this card's answer. */
  send: (text: string, chosen: readonly string[]) => void
}

export function useMobileBotOfferAnswer(
  botId: string,
  cardId: string,
  connector?: ConnectorOfferSource
): MobileBotOfferAnswer {
  const t = useMobileTranslation()
  const host = useMobileBotCardHost()
  const queryClient = useQueryClient()
  const card = useContext(MobileBotCardSendContext)
  const takesCardAnswers = useRouteCapability(BOTS_OFFER_ANSWER_RUNTIME_CAPABILITY)
  const bot = useHostBotById(botId)
  const [error, setError] = useState<string | null>(null)
  const answer = bot?.offerAnswers?.find((entry) => entry.cardId === cardId)
  const answerOffer = (
    update: BotOfferAnswer & ({ dismissed: true } | { sent: { chosen: string[] } }),
    text: string
  ): void => {
    const client = host?.client
    if (!client || !host || !bot) {
      return
    }
    setError(null)
    const cardAnswer = takesCardAnswers
      ? async (line: string, sessionId: string) =>
          botOfferAnswerSend.interpret(
            await botOfferAnswerSend.request(client, {
              botId,
              sessionId,
              text: line,
              dismissedConnector: update.dismissed ? connector : undefined
            })
          ).sent
      : null
    void answerBotOffer(update, {
      update: async (offerAnswer) =>
        publishHostBot(
          host.hostKey,
          botUpdate.interpret(await botUpdate.request(client, { botId, updates: { offerAnswer } }))
            .bot,
          queryClient
        ),
      send: async () => (await mobileBotOfferTell(card, cardAnswer, text)) === true,
      deliveryUnknown: isRpcDeliveryUnknown
    })
      .then((outcome) => {
        if (outcome === 'refused') {
          setError(t('chat.botCards.offer.notSent', "Couldn't send that to the bot. Try again."))
        }
      })
      .catch((caught: unknown) => setError(errorMessage(caught)))
  }
  return {
    ready: bot !== null && host?.client != null,
    dismissed: answer?.dismissed === true,
    sent: answer?.sent?.chosen ?? null,
    error,
    clearError: () => setError(null),
    dismiss: () =>
      answerOffer(
        { cardId, dismissed: true },
        // The card answer keeps the words the bot was promised; typed stays as before.
        takesCardAnswers && card?.sessionId
          ? BOT_OFFER_DISMISS_ANSWER
          : t('chat.botCards.offer.dismiss', 'Dismiss')
      ),
    send: (text, chosen) => answerOffer({ cardId, sent: { chosen: [...chosen] } }, text)
  }
}
