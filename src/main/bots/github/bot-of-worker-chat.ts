import type { Bot } from '#shared/bot-types'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import type { RuntimeBotsPart } from '../../runtime/agent-session/runtime-bots-part'
import { canonicalOrcaSessionId } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { RuntimeOrchestrationPart } from '../../runtime/orchestration/runtime-orchestration-part'
import { dispatchReadsMail } from '../../runtime/orchestration/db/dispatch-mailbox-selection'
import { dispatchCreator } from '../../runtime/rpc/methods/orchestration/messaging/bot-recipient'
import { botOfSession } from '../chats/bot-session-tabs'

/** The bot whose chat started this worker's chat, also through other workers; null for any other chat.
 *  `working`: its newest task is still open. After that the chat is its person's to go on in. */
export function botOfWorkerChat(
  bots: Pick<RuntimeBotsPart, 'records'>,
  orchestration: Pick<RuntimeOrchestrationPart, 'getExistingOrchestrationDb'>,
  sessionId: string
): { bot: Bot; working: boolean } | null {
  const db = bots.records.enabled() ? orchestration.getExistingOrchestrationDb() : null
  if (!db || !isOrcaSessionId(sessionId)) {
    return null
  }
  const id = db.dispatchBriefs.workerChatDispatch(canonicalOrcaSessionId(sessionId))
  const dispatch = id ? db.dispatches.getDispatchContextById(id) : undefined
  const starter = dispatch && dispatchCreator(db, dispatch).sessionId
  const bot = starter ? botOfSession(bots.records, starter) : null
  return dispatch && bot ? { bot, working: dispatchReadsMail(dispatch) } : null
}
