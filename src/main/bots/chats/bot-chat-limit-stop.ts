import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { readStructuredMailAdmitFacts } from '../../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import { botTurnFailuresReported } from '../requests/bot-turn-failure-reports'
import { botOfSession } from './bot-session-tabs'

/** A bot's chat stopped at a usage limit: 'over' once Orca plainly won't continue it, else 'open',
 *  an unclear plan included. Null for any other chat. */
export async function readBotLimitStop(
  runtime: OrcaRuntimeService,
  sessionId: string
): Promise<'open' | 'over' | null> {
  const bot = botOfSession(runtime.parts.bots.records, sessionId)
  if (!bot) {
    return null
  }
  // Only the report of a failed turn knows whether the chat moves to another account.
  await botTurnFailuresReported(sessionId)
  const facts = await readStructuredMailAdmitFacts(sessionId)
  const limit = facts?.attached ? facts.failedTurn?.usageLimit : undefined
  if (!limit) {
    return null
  }
  const deps = getStructuredAgentSessionHost()?.deps
  const settingOff =
    deps?.usageLimitAutoContinue?.isEnabled(deps.store.getRecord(sessionId)?.provider) === false
  const asleep = limit.state === 'off' && limit.off === 'asleep'
  const ended = ['cancelled', 'failed', 'off'].includes(limit.state) && !asleep
  return bot.paused || settingOff || ended ? 'over' : 'open'
}
