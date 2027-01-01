import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { chatHoldsAgentMail } from './bot-chat-mail-hold'
import { botOfSession } from './bot-session-tabs'

/** Orca itself continues this chat from its usage limit, by the plan as it stands now. */
export async function limitedChatContinues(
  runtime: OrcaRuntimeService,
  sessionId: string
): Promise<boolean> {
  const limits = getStructuredAgentSessionHost()?.usageLimitContinue
  const wait = await limits?.readCleanupUsageLimitWait(sessionId).catch(() => null)
  // A paused bot's chat rests until someone resumes it.
  return wait === 'waiting' && !botOfSession(runtime.parts.bots.records, sessionId)?.paused
}

/** A bot's chat holds its mail at a usage limit that only a person can continue. */
export async function botMailNeedsPerson(
  runtime: OrcaRuntimeService,
  sessionId: string
): Promise<boolean> {
  return (
    botOfSession(runtime.parts.bots.records, sessionId) !== null &&
    (await chatHoldsAgentMail(runtime, sessionId)) &&
    !(await limitedChatContinues(runtime, sessionId))
  )
}
