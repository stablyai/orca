// `orca bot group create --offer`: a bot proposes a group chat, and Orca puts a card in its chat.
// Nothing is created until the owner presses Create group on it.
import { randomUUID } from 'node:crypto'
import {
  BOT_GROUP_OFFER_MAX_MEMBERS,
  BotGroupOfferRequest,
  botGroupOfferBody
} from '#shared/bots/groups/bot-group-offer'
import { isBotBackgroundRun } from '../../../../../bots/automations/bot-background-run-records'
import { isBotOwnChat } from '../../../../../bots/chats/bot-own-chat'
import { botOfSession } from '../../../../../bots/chats/bot-session-tabs'
import { LOOK_AROUND_REFUSAL } from '../../../../../bots/bot-look-around-policy'
import { requireLocalGroupBots } from '../../../../../bots/groups/bot-group-local-bots'
import { refuseBotGroupRoomCard } from '../../../../../bots/groups/bot-group-session-access'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { loadBotSubsystems } from '../../../../construction/bot-subsystems-slot'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { readAgentSessionRecordStore } from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { loadOrchestrationDbClass } from '../../../../orchestration/db/orchestration-db-class'
import { defineMethod, InvalidArgumentError } from '../../../core'

export const BOT_GROUP_CREATE_OFFER_METHOD = defineMethod({
  name: 'bots.groups.createOffer',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: BotGroupOfferRequest,
  handler: async (
    { callerSessionId, name, purpose, botIds, withoutCaller },
    { runtime, pairedDeviceId, orchestrationCaller }
  ) => {
    runtime.parts.bots.records.assertEnabled()
    // Require transport-verified session identity matching callerSessionId; paired callers cannot propose.
    const verifiedSessionId = sessionCallerOf(orchestrationCaller)?.sessionId
    if (
      pairedDeviceId !== undefined ||
      !verifiedSessionId ||
      verifiedSessionId !== callerSessionId
    ) {
      throw new InvalidArgumentError("Run this from a bot's own chat.")
    }
    const bot = botOfSession(runtime.parts.bots.records, callerSessionId)
    if (!bot) {
      throw new InvalidArgumentError("Run this from a bot's chat.")
    }
    const store = readAgentSessionRecordStore()
    const record = store?.getRecord(callerSessionId) ?? null
    if (
      runtime.parts.bots.lookAround.botOfLook(callerSessionId) ||
      runtime.parts.bots.lookAround.botOfTidyUp(callerSessionId) ||
      (record !== null && isBotBackgroundRun(runtime.parts.bots.lookAround, record))
    ) {
      throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
    }
    refuseBotGroupRoomCard(callerSessionId)
    if (
      !store ||
      !record ||
      !isBotOwnChat(record, runtime.parts.orchestration.getOrchestrationDb(), store)
    ) {
      throw new InvalidArgumentError("Run this from a bot's own chat.")
    }
    if (new Set(botIds).size !== botIds.length) {
      throw new InvalidArgumentError('Each bot can only be listed once in a group offer.')
    }
    const others = botIds.filter((id) => id !== bot.id)
    const wanted = withoutCaller ? others : [bot.id, ...others]
    if (wanted.length === 0) {
      throw new InvalidArgumentError(
        'Name the bots for the group with --bot <name>, as `orca bot list` shows them.'
      )
    }
    if (wanted.length > BOT_GROUP_OFFER_MAX_MEMBERS) {
      throw new InvalidArgumentError(
        `A group offer can have at most ${BOT_GROUP_OFFER_MAX_MEMBERS} bots, including yourself.`
      )
    }
    const members = requireLocalGroupBots(runtime.parts.bots.records, wanted).map((member) => ({
      botId: member.id,
      name: member.name
    }))
    const host = getStructuredAgentSessionHost()
    // Null for a session this host doesn't run.
    const destination = await host?.captureAgentStartDestination(callerSessionId)
    if (!host || !destination) {
      throw new InvalidArgumentError('Run this from your chat in Orca.')
    }
    const [bots] = await Promise.all([loadBotSubsystems(), loadOrchestrationDbClass()])
    const groups = bots.runtimeBotGroups(runtime)
    const offeredAt = Date.now()
    const offerId = randomUUID()
    const offer = {
      botId: bot.id,
      offerId,
      name,
      members,
      ...(purpose ? { purpose } : {}),
      offeredAt
    }
    // Persist the authoritative offer as unpublished before appending the card so no visible card
    // can miss its record, while unpublished rows are never accepted without journal evidence.
    groups.store.saveOffer(offer, callerSessionId)
    const appended = await host.appendAgentStart(
      destination,
      {
        body: botGroupOfferBody(offer, bot.name),
        messageId: `bot-group-offer:${offerId}`
      },
      offeredAt
    )
    if (!appended) {
      // Definite refusal (context/epoch changed before commit): safe to remove the unpublished row.
      groups.store.deleteOffer(offerId)
      throw new InvalidArgumentError('Your asking chat changed before the offer could be shown.')
    }
    groups.store.markOfferPublished(offerId)
    // On a thrown append (potentially indeterminate commit), keep the unpublished row so acceptance
    // can verify card existence against the journal instead of stranding a committed card.
    return {
      offered: true,
      message: `Your owner now sees a card proposing the group ${name} with ${members.map((member) => member.name).join(', ')}. Nothing is created until they press Create group; ${members[0].name} answers there by default.`
    }
  }
})
