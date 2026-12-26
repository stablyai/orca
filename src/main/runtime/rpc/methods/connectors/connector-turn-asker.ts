// `orca bot asker`: who asked the calling bot chat's running turn, as Orca stamped each message.
import { defineMethod } from '../../core'
import { ConnectorActError } from './connector-act-error'
import { readBotTurn } from '../orchestration/messaging/bot-recipient'
import { botOfSession } from '../../../../bots/chats/bot-session-tabs'
import { requireStructuredHost } from '../../../../bots/hosts/bot-structured-host'
import { sessionCallerOf } from '../../../orchestration/addressing/orchestration-caller-identity'

const NOT_A_BOT_CHAT = "Run this from a bot's chat; it answers only for that chat's own turn."
const NO_TURN = 'No turn of this chat is running, or it changed while Orca read it. Try again.'
const NO_ASKER =
  'Only an automation, a worker report, an item comment, a command or nothing woke this turn, so it names no asker.'

export const CONNECTOR_TURN_ASKER_METHOD = defineMethod({
  name: 'connector.turnAsker',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: null,
  handler: async (_params, { runtime, orchestrationCaller }) => {
    // The session Orca resolved for this request; nothing the call names can widen it.
    const sessionId = sessionCallerOf(orchestrationCaller)?.sessionId
    const bot = sessionId && runtime.bots.enabled() ? botOfSession(runtime.bots, sessionId) : null
    if (!sessionId || !bot) {
      throw new ConnectorActError('not_a_bot_session', NOT_A_BOT_CHAT)
    }
    const host = await requireStructuredHost(runtime)
    const runningId = () => host.publishedWork(sessionId)?.activeTurn?.item.itemId
    const before = runningId()
    if (!before) {
      throw new ConnectorActError('no_running_turn', NO_TURN)
    }
    const { turn, conversation } = await readBotTurn(
      runtime,
      runtime.getOrchestrationDb(),
      sessionId
    )
    if (turn.turnItemId !== before || runningId() !== before) {
      throw new ConnectorActError('no_running_turn', NO_TURN)
    }
    if (turn.readBack || !turn.sentBy?.length) {
      throw new ConnectorActError('no_person_asked', NO_ASKER)
    }
    return {
      sessionId,
      botId: bot.id,
      turnId: turn.turnItemId,
      askedBy: turn.sentBy,
      conversation: conversation
        ? { source: conversation.source, externalId: conversation.externalId }
        : null
    }
  }
})
