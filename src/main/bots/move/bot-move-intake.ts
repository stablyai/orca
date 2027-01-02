// What comes through the cloud for a bot that is being moved is left unconfirmed: the cloud hands it out
// again, here or where the bot went.
import { ConnectorDelivery } from '#shared/connectors/connector-cloud-schemas'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import { placeLaunchTarget } from '../../connector-cloud/connector-places'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { botOfSession } from '../chats/bot-session-tabs'

/** Null where it is for none of the bots, undefined where it doesn't say. */
function botOfDelivery(
  bots: OrcaRuntimeService['parts']['bots'],
  delivery: ConnectorDelivery
): string | null | undefined {
  if ('botId' in delivery) {
    return delivery.botId
  }
  if (delivery.kind === 'start') {
    return placeLaunchTarget(delivery.placeId)?.botId ?? null
  }
  if (delivery.kind === 'pr_event') {
    return null
  }
  const { records } = bots
  const chat = bots.getExternalConversationSeam()?.linkedChat(delivery.conversation)
  if (!chat) {
    return undefined
  }
  const home = botOfHomeWorkspace(records.list(), chat.worktreeId)
  return chat.bot?.botId ?? (home ?? botOfSession(records, chat.sessionId))?.id ?? null
}

/** The deliveries of a poll that can be taken now, in their order. The cloud gives a bot away only once
 *  nothing waits for it, so each of the others ends the move. */
export function deliveriesToTake(
  runtime: OrcaRuntimeService,
  raws: readonly unknown[]
): readonly unknown[] {
  const { bots } = runtime.parts
  const { departures } = bots.records
  const leaving = departures.leaving()
  if (leaving.size === 0) {
    return raws
  }
  // A conversation has no chat yet while its start is in the same poll, or still the one from before.
  const started = new Map<string, string | null | undefined>()
  return raws.filter((raw) => {
    const delivery = ConnectorDelivery.safeParse(raw).data
    const conversation = JSON.stringify(delivery?.conversation)
    const named = delivery && botOfDelivery(bots, delivery)
    const follows = named === undefined || delivery?.kind === 'send'
    const botId = follows && started.has(conversation) ? started.get(conversation) : named
    if (delivery?.kind === 'start') {
      started.set(conversation, botId)
    }
    // One that says no bot waits only for a move, which ends: a bot can wait for its new owner for long.
    const waiting =
      botId === undefined ? [...departures.moving()] : leaving.has(botId ?? '') ? [botId!] : []
    waiting.forEach(departures.turnsAway)
    return waiting.length === 0
  })
}
