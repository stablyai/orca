import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { botTurnFailuresReported } from '../requests/bot-turn-failure-reports'
import { chatHoldsAgentMail } from './bot-chat-mail-hold'
import { botOfSession } from './bot-session-tabs'

/** A bot's chat stopped at a usage limit: 'open' while Orca may still continue it by itself or the
 *  plan can't be read now, else 'over'. Null for any other chat. */
export async function readBotLimitStop(
  runtime: OrcaRuntimeService,
  sessionId: string
): Promise<'open' | 'over' | null> {
  const bot = botOfSession(runtime.parts.bots.records, sessionId)
  // Only the report of a failed turn knows whether the chat moves to another account.
  await botTurnFailuresReported(sessionId)
  const host = getStructuredAgentSessionHost()
  if (!bot || !host || !(await chatHoldsAgentMail(runtime, sessionId))) {
    return null
  }
  try {
    const cut = await (await host.conversation(sessionId)).journal.reads.usageLimitCut()
    if (!cut || bot.paused) {
      return 'over'
    }
    const limits = host.usageLimitContinue
    const switching = limits.switchHoldsEnd(sessionId, cut)
    const plan = await limits.disposition(sessionId, cut.turnItemId)
    return plan === 'pending' || (switching && switching !== 'moved') ? 'open' : 'over'
  } catch {
    return 'open'
  }
}
