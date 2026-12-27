import { isBotGroupMemberSession } from '../../../shared/bots/groups/bot-group'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../runtime/orchestration/addressing/orchestration-caller-identity'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { runtimeBotGroups } from './bot-group-runtime'

const unbound = (): void => undefined

/** Reads a group member's live room turn as its send starts. The resolved bind links the sent
 *  message to that turn before delivery, so even a fast reply wakes the member there. */
export function prepareGroupMailBinding(
  runtime: OrcaRuntimeService,
  caller: OrchestrationEntryCaller | undefined
): Promise<(messageId: string) => void> {
  const sessionId = sessionCallerOf(caller)?.sessionId
  if (!isBotGroupMemberSession(sessionId)) {
    return Promise.resolve(unbound)
  }
  const groups = runtimeBotGroups(runtime)
  return groups.captureLiveOperation(sessionId).then(
    (operationId) =>
      operationId ? (messageId) => groups.store.bindPeerMail(messageId, operationId) : unbound,
    (error: unknown) => {
      console.warn('[bot-groups] reading the room turn for a send failed', error)
      return unbound
    }
  )
}
