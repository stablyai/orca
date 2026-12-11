import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { runtimeBotGroups } from './bot-group-runtime'

/** Reads a group member's live room turn as its cross-machine send starts. The returned bind links
 *  the sent message to that turn before delivery, so even a fast reply wakes the member there. */
export function prepareGroupPeerMailBinding(
  runtime: OrcaRuntimeService,
  sessionId: string | undefined
): (messageId: string) => Promise<void> {
  if (!sessionId || !isBotGroupMemberSession(sessionId)) {
    return () => Promise.resolve()
  }
  const groups = runtimeBotGroups(runtime)
  const operation = groups.captureLiveOperation(sessionId).catch((error: unknown) => {
    console.warn('[bot-groups] reading the room turn for a cross-machine send failed', error)
    return null
  })
  return async (messageId) => {
    const operationId = await operation
    if (operationId) {
      groups.store.bindPeerMail(messageId, operationId)
    }
  }
}
