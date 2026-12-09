import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { updateBot, useCardBot } from '@/lib/bot-catalog'
import type { BotAgentSetOfferRecord } from '../../../../shared/bots/bot-agent-set-offer'
import { AgentIcon } from '../agent/icons/AgentIcon'
import { NativeChatCardFrame, NativeChatCardStatus } from './NativeChatCardFrame'
import { NativeChatOfferActions, useNativeChatOffer } from './NativeChatOfferActions'

async function applyBotAgentOffer(
  ref: Parameters<typeof updateBot>[0],
  offer: Pick<BotAgentSetOfferRecord, 'agent' | 'model'>,
  setBusy: (busy: boolean) => void
): Promise<boolean> {
  setBusy(true)
  try {
    await updateBot(ref, {
      agent: offer.agent,
      launch: offer.model ? { model: offer.model } : null
    })
    return true
  } finally {
    setBusy(false)
  }
}

export function NativeChatBotAgentSetOfferCard({
  offer,
  messageId,
  fallback
}: {
  offer: BotAgentSetOfferRecord
  messageId: string
  fallback: string
}): React.JSX.Element {
  const t = useTranslate()
  const { bot, ref } = useCardBot(offer.botId)
  const cardOffer = useNativeChatOffer(offer.botId, messageId)
  const [busy, setBusy] = useState(false)
  if (!bot) {
    return <p className="text-sm text-chat-foreground-faint">{fallback}</p>
  }
  const applied =
    cardOffer.sent !== null ||
    (bot.agent === offer.agent && (offer.model === undefined || bot.launch?.model === offer.model))
  const nextLabel = getAgentLabel(offer.agent)
  const prevLabel = getAgentLabel(offer.previousAgent)
  const handleApply = () => {
    cardOffer.answer(
      () => applyBotAgentOffer(ref, offer, setBusy),
      [offer.agent, ...(offer.model ? [offer.model] : [])]
    )
  }
  const status = applied ? (
    <NativeChatCardStatus tone="success">
      {t('components.native-chat.agentSetOffer.applied', 'Updated')}
    </NativeChatCardStatus>
  ) : cardOffer.dismissed ? (
    <NativeChatCardStatus tone="muted">
      {t('components.native-chat.offerCard.dismissed', 'Not now')}
    </NativeChatCardStatus>
  ) : null

  return (
    <NativeChatCardFrame
      avatar={<AgentIcon agent={offer.agent} className="mt-0.5 size-6 shrink-0" />}
      heading={t('components.native-chat.agentSetOffer.heading', 'Default agent change')}
      status={status}
      title={t(
        'components.native-chat.agentSetOffer.title',
        'Switch {{name}} to {{agent}}{{model}}',
        {
          name: bot.name,
          agent: nextLabel,
          model: offer.model ? ` (${offer.model})` : ''
        }
      )}
      footer={
        applied ? undefined : (
          <NativeChatOfferActions offer={cardOffer}>
            <Button type="button" size="sm" disabled={busy} onClick={handleApply}>
              {t('components.native-chat.agentSetOffer.apply', 'Apply for new chats')}
            </Button>
          </NativeChatOfferActions>
        )
      }
    >
      <p className="mt-1 text-xs text-muted-foreground">
        {t(
          'components.native-chat.agentSetOffer.detail',
          'Changes the default for new chats from {{prev}} to {{next}}. Existing chats keep their current agent.',
          {
            prev: offer.previousModel ? `${prevLabel} (${offer.previousModel})` : prevLabel,
            next: offer.model ? `${nextLabel} (${offer.model})` : nextLabel
          }
        )}
      </p>
    </NativeChatCardFrame>
  )
}
