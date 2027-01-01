// What comes in from outside for a bot that is being moved waits until that is decided: then it is answered
// here, or left to the other computer.
import { ConnectorDelivery } from '#shared/connectors/connector-cloud-schemas'
import { placeLaunchTarget } from '../../connector-cloud/connector-places'
import type { StorePartsPick } from '../../persistence/loading-store/store-parts'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { botOfSession } from '../chats/bot-session-tabs'

export type MovingAway = (botId: string) => 'leaving' | 'gone' | undefined

/** For a chat app of this computer, which finds its bot itself and must not confirm what the bot won't see. */
export const movingAwayIn =
  (store: StorePartsPick<{ bots: 'getBotOfferRow' }>): MovingAway =>
  (botId) => {
    const row = store.parts.bots.getBotOfferRow('botDeparture', botId)
    return row && (row.state === 'gone' ? 'gone' : 'leaving')
  }

function botOfDelivery(runtime: OrcaRuntimeService, raw: unknown): string | null {
  const parsed = ConnectorDelivery.safeParse(raw)
  if (!parsed.success) {
    return null
  }
  const delivery = parsed.data
  if ('botId' in delivery) {
    return delivery.botId
  }
  if (delivery.kind === 'start') {
    return placeLaunchTarget(delivery.placeId)?.botId ?? null
  }
  const { bots } = runtime.parts
  const chat = bots.getExternalConversationSeam()?.linkedChat(delivery.conversation)
  return chat ? (botOfSession(bots.records, chat.sessionId)?.id ?? null) : null
}

/** The cloud lets the other computer take a bot only once nothing waits for the old one, so a delivery
 *  ends the move, which starts again when the bot has answered. */
export function botDecidedForDelivery(
  runtime: OrcaRuntimeService,
  raw: unknown
): Promise<'here' | 'gone'> | undefined {
  const { departures } = runtime.parts.bots.records
  const botId = departures.leaving().size > 0 ? botOfDelivery(runtime, raw) : null
  const decided = botId ? departures.decided(botId) : undefined
  if (botId && decided) {
    void departures.callOff(botId)
  }
  return decided
}
