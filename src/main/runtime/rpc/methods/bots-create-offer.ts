// `orca bot create --offer`: a bot proposes a new bot, and Orca puts a card in its chat. Nothing is
// created until the owner presses Create bot on it.
import { randomUUID } from 'node:crypto'
import { parseBotAvatar, randomMascotAvatar } from '../../../../shared/bot-avatar'
import {
  BOT_CREATE_OFFER_DESTINATION_FRAME_KIND,
  botCreateOfferBody,
  botCreateOfferText,
  type BotCreateOffer
} from '../../../../shared/bots/bot-proposal'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../../../shared/agent-session/journal/agent-session-turn-notice'
import type { AgentJournalPlainStatusItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { tuiAgentDisplayName } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { BotCreateOfferRequest } from '../../../../shared/rpc-contract/bots-params'
import { botOfSession } from '../../../bots/bot-session-tabs'
import { LOOK_AROUND_REFUSAL } from '../../../bots/bot-look-around-policy'
import { refuseBotGroupRoomCard } from '../../../bots/bot-group-session-access'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  boundPayload,
  PROVIDER_FRAME_PAYLOAD_LIMITS
} from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import { defineMethod, InvalidArgumentError } from '../core'
import { checkBotOfferDestination } from './bots-create-offer-destination'

function remoteBotOfferBody(offer: BotCreateOffer, botName: string): AgentJournalPlainStatusItem {
  const payload = boundPayload(JSON.stringify(offer), PROVIDER_FRAME_PAYLOAD_LIMITS)
  if (payload.truncated) {
    throw new InvalidArgumentError('This remote bot offer is too long to save.')
  }
  // The notice envelope keeps the chat readable and the offer inert on older builds.
  return {
    kind: 'status',
    text: botCreateOfferText(offer, botName),
    presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION,
    providerFrame: { provider: 'orca', kind: BOT_CREATE_OFFER_DESTINATION_FRAME_KIND, payload }
  }
}

export const BOT_CREATE_OFFER_METHOD = defineMethod({
  name: 'bots.createOffer',
  permission: 'workspace',
  params: BotCreateOfferRequest,
  handler: async ({ callerSessionId, on, ...proposal }, { runtime, pairedDeviceId }) => {
    runtime.bots.assertEnabled()
    // A session id names a chat only on its own host.
    const bot = pairedDeviceId === undefined ? botOfSession(runtime.bots, callerSessionId) : null
    if (!bot) {
      throw new InvalidArgumentError("Run this from a bot's chat.")
    }
    if (runtime.lookAround.botOfLook(callerSessionId)) {
      throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
    }
    const wanted = proposal.name.toLowerCase()
    if (
      on === undefined &&
      runtime.bots.list().some((entry) => entry.name.toLowerCase() === wanted)
    ) {
      return {
        offered: false,
        message: `Your owner already has a bot named ${proposal.name}; no card was shown. Pick another name.`
      }
    }
    refuseBotGroupRoomCard(callerSessionId)
    const host = getStructuredAgentSessionHost()
    // Null for a session this host doesn't run.
    const chat = await host?.captureAgentStartDestination(callerSessionId)
    if (!host || !chat) {
      throw new InvalidArgumentError('Run this from your chat in Orca.')
    }
    const agent = proposal.agent ?? bot.agent
    const remote =
      on === undefined ? null : await checkBotOfferDestination(runtime, on, proposal.name, agent)
    if (remote?.nameTaken) {
      return {
        offered: false,
        message: `${remote.destination.label} already has a bot named ${proposal.name}; no offer was shown. Pick another name.`
      }
    }
    const mascot = parseBotAvatar(randomMascotAvatar(null))
    const offeredAt = Date.now()
    const offerId = randomUUID()
    const offer = {
      botId: bot.id,
      offerId,
      proposal: { ...proposal, ...(mascot?.kind === 'mascot' ? { mascot: mascot.id } : {}) },
      offeredAt
    }
    const appended = await host.appendAgentStart(
      chat,
      {
        body: remote
          ? remoteBotOfferBody(
              { ...offer, proposal: { ...offer.proposal, agent, destination: remote.destination } },
              bot.name
            )
          : botCreateOfferBody(offer, bot.name),
        messageId: `bot-create-offer:${offerId}`
      },
      offeredAt
    )
    if (remote) {
      if (!appended) {
        throw new InvalidArgumentError('Your asking chat changed before the offer could be shown.')
      }
      return {
        offered: true,
        message: `Your owner now sees an offer for ${proposal.name} on ${remote.destination.label}. Accepting it requires remote bot creation support.`
      }
    }
    const agentLabel = proposal.agent
      ? ` on ${tuiAgentDisplayName(proposal.agent) ?? proposal.agent}`
      : ''
    return {
      offered: true,
      message: `Your owner now sees a card proposing ${proposal.name}${agentLabel}. Nothing is created until they press Create bot; if they create it, it starts with this purpose in its SOUL.md${proposal.worktrees?.length ? ' and takes over those workspaces' : ''}.`
    }
  }
})
