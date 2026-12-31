import type { z } from 'zod'
import type { BotGroup, BotGroupCreate } from '#shared/bots/groups/bot-group'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { InvalidArgumentError } from '../../runtime/rpc/core'
import { createBotGroup } from './bot-group-membership'
import type { BotGroupRuntime } from './bot-group-runtime'

export type BotGroupCreated = { group: BotGroup; existing: boolean }

function sameBotIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index])
}

/** A new group; from a bot's offer card, bound to the saved offer and its generation so
 *  double-presses reuse the live group while stale presses after delete are rejected. */
export function createBotGroupOnce(
  groups: BotGroupRuntime,
  input: z.infer<typeof BotGroupCreate>
): Promise<BotGroupCreated> {
  const fromOffer = input.fromOffer
  if (!fromOffer) {
    return createBotGroup(groups, input).then((group) => ({ group, existing: false }))
  }
  return runKeyedSerializedOperation(groups.queues, `offer:${fromOffer.offerId}`, async () => {
    if (input.remoteBots !== undefined) {
      throw new InvalidArgumentError('Offered groups support local bots on this computer only.')
    }
    const saved = groups.store.getOffer(fromOffer.offerId)
    if (!saved) {
      throw new InvalidArgumentError('This group offer was not found.')
    }
    if (saved.offer.botId !== fromOffer.botId) {
      throw new InvalidArgumentError('This group offer does not match the proposing bot.')
    }
    const savedBotIds = saved.offer.members.map((member) => member.botId)
    if (input.name !== saved.offer.name || !sameBotIds(input.botIds, savedBotIds)) {
      throw new InvalidArgumentError('This group acceptance does not match the saved offer.')
    }
    if (saved.generation !== fromOffer.generation) {
      throw new InvalidArgumentError(
        'This group offer has changed since it was shown. Refresh and press Create group again.'
      )
    }
    if (!saved.published) {
      const host = getStructuredAgentSessionHost()
      let cardExists = false
      if (host && saved.sessionId) {
        try {
          cardExists = await host.hasAgentStartMessage(
            saved.sessionId,
            `bot-group-offer:${saved.offer.offerId}`
          )
        } catch {
          cardExists = false
        }
      }
      if (!cardExists) {
        throw new InvalidArgumentError('This group offer was not published yet.')
      }
      groups.store.markOfferPublished(saved.offer.offerId)
    }
    if (saved.acceptedGroupId) {
      const existing = groups.store.readRecord(saved.acceptedGroupId)
      if (existing === 'unreadable') {
        throw new InvalidArgumentError('Could not verify the group created from this offer.')
      }
      if (existing !== 'missing') {
        return { group: existing, existing: true }
      }
      // Group row vanished outside deleteBotGroup: advance generation and notify readers before requiring a fresh press.
      groups.store.reopenOfferForGroup(saved.acceptedGroupId)
      groups.changed()
      throw new InvalidArgumentError(
        'This group was already created and deleted. Press Create group again to recreate it.'
      )
    }
    groups.runtime.parts.bots.records.assertEnabled()
    const proposer = groups.runtime.parts.bots.records
      .list()
      .find((bot) => bot.id === saved.offer.botId && bot.hostId === 'local')
    if (!proposer) {
      throw new InvalidArgumentError('The bot that proposed this group is no longer available.')
    }
    const authoritativeInput: z.infer<typeof BotGroupCreate> = {
      name: saved.offer.name,
      botIds: savedBotIds,
      fromOffer: {
        botId: saved.offer.botId,
        offerId: saved.offer.offerId,
        generation: saved.generation
      }
    }
    return { group: await createBotGroup(groups, authoritativeInput), existing: false }
  })
}
