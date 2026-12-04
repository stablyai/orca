/** Whether a bot's chat would hold another agent's mail instead of waking for it. */

import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { readFailedTurnHold } from '../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import { requireStructuredHost } from './bot-chat-session'

export async function readBotChatMailHold(runtime: OrcaRuntimeService, sessionId: string) {
  try {
    const host = await requireStructuredHost(runtime)
    return await readFailedTurnHold(host, sessionId, 'published')
  } catch (error) {
    console.warn('[bots] could not read whether a chat holds mail', error)
    return null
  }
}
