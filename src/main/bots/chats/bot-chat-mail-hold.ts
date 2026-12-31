/** Whether a bot's chat would hold another agent's mail instead of waking for it. */

import type { ChatHostRuntime } from '../../runtime/session-tabs/chat/structured-chat-host-contract'
import { requireStructuredHost } from './bot-chat-session'

/** A chat whose last turn stopped at a usage limit holds other agents' mail until automatic continue
 *  runs, quota clears without a scheduled continue, or the owner continues it. An unreadable chat is
 *  taken as not holding it. */
export async function chatHoldsAgentMail(
  runtime: ChatHostRuntime,
  sessionId: string
): Promise<boolean> {
  try {
    const host = await requireStructuredHost(runtime)
    return await (await host.conversation(sessionId)).journal.queuedMessages.failureHolds()
  } catch (error) {
    console.warn('[bots] could not read whether a chat holds mail', error)
    return false
  }
}
