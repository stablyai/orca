import type { Bot } from '#shared/bot-types'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import type { RuntimeBotsPart } from '../../runtime/agent-session/runtime-bots-part'
import { canonicalOrcaSessionId } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { RuntimeOrchestrationPart } from '../../runtime/orchestration/runtime-orchestration-part'
import { dispatchCreator } from '../../runtime/rpc/methods/orchestration/messaging/bot-recipient'
import { botOfSession } from '../chats/bot-session-tabs'

/** The bot whose chat started this worker's chat, also through other workers, and also once its task
 *  is over; null for any other chat. */
export function botOfWorkerChat(
  bots: Pick<RuntimeBotsPart, 'records'>,
  orchestration: Pick<RuntimeOrchestrationPart, 'getExistingOrchestrationDb'>,
  sessionId: string
): Bot | null {
  const db = bots.records.enabled() ? orchestration.getExistingOrchestrationDb() : null
  if (!db || !isOrcaSessionId(sessionId)) {
    return null
  }
  const id = db.dispatchBriefs.workerChatDispatch(canonicalOrcaSessionId(sessionId))
  const dispatch = id ? db.dispatches.getDispatchContextById(id) : undefined
  const starter = dispatch && dispatchCreator(db, dispatch).sessionId
  return starter ? botOfSession(bots.records, starter) : null
}
