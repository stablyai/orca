/** Whether a bot's chat would hold another agent's mail instead of waking for it. */

import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { requireStructuredHost } from './bot-chat-session'

/** A chat whose last turn stopped at a usage limit holds other agents' mail until automatic continue
 *  runs, quota clears without a scheduled continue, or the owner continues it. An unreadable chat is
 *  taken as not holding it. */
export async function chatHoldsAgentMail(
  runtime: OrcaRuntimeService,
  sessionId: string
): Promise<boolean | 'failed'> {
  try {
    const host = await requireStructuredHost(runtime)
    if (!(await (await host.conversation(sessionId)).journal.queuedMessages.failureHolds())) {
      return false
    }
    const state = await host.readUsageLimitContinue(sessionId).catch(() => null)
    return state?.state === 'failed' && host.deps.usageLimitAutoContinue?.isEnabled() !== false
      ? 'failed'
      : true
  } catch (error) {
    console.warn('[bots] could not read whether a chat holds mail', error)
    return false
  }
}
