/** Whether a bot's chat would hold another agent's mail instead of waking for it. */

import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { requireStructuredHost } from './bot-chat-session'

/** A chat whose last turn stopped at a usage limit holds other agents' mail until automatic continue
 *  runs at the reset or its owner continues it; other failures do not hold it. An unreadable chat is
 *  taken as `ifUnreadable`: not holding it, unless the caller must not guess. */
export async function chatHoldsAgentMail(
  runtime: OrcaRuntimeService,
  sessionId: string,
  ifUnreadable = false
): Promise<boolean> {
  try {
    const host = await requireStructuredHost(runtime)
    return await (await host.conversation(sessionId)).journal.queuedMessages.failureHolds()
  } catch (error) {
    console.warn('[bots] could not read whether a chat holds mail', error)
    return ifUnreadable
  }
}
