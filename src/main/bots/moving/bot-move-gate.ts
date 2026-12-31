// While a bot moves, neither of its two homes takes a message or resumes, so it never works twice.
import type { BotController } from '../core/bot-controller'
import { botOfSession } from '../chats/bot-session-tabs'

type GateRuntime = { parts: { bots: { records: Pick<BotController, 'list'> } } }

const MOVING =
  'This bot is moving to another computer. It takes messages again when the move is done or canceled.'

export function assertBotNotMoving(runtime: GateRuntime, botId: string): void {
  if (runtime.parts.bots.records.list().some((bot) => bot.id === botId && bot.move)) {
    throw new Error(MOVING)
  }
}

export function assertChatNotMoving(runtime: GateRuntime, sessionId: string): void {
  const { records } = runtime.parts.bots
  if (records.list().some((bot) => bot.move) && botOfSession(records, sessionId)?.move) {
    throw new Error(MOVING)
  }
}
