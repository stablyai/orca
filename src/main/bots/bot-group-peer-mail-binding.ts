import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { runtimeBotGroups } from './bot-group-runtime'

/** Captures a group member's live room turn as an outbound send starts. Returns `null`
 *  synchronously for non-group senders; otherwise resolves to a synchronous message binder. */
export function captureGroupPeerMailBinding(
  runtime: OrcaRuntimeService,
  sessionId: string | undefined
): Promise<((messageId: string) => void) | null> | null {
  if (!sessionId || !isBotGroupMemberSession(sessionId)) {
    return null
  }
  const groups = runtimeBotGroups(runtime)
  return groups
    .captureLiveOperation(sessionId)
    .then((operationId) =>
      operationId ? (messageId: string) => groups.store.bindPeerMail(messageId, operationId) : null
    )
    .catch((error: unknown) => {
      console.warn('[bot-groups] reading the room turn for an outbound send failed', error)
      return null
    })
}

/** Reads a group member's live room turn as its cross-machine send starts. The returned bind links
 *  the sent message to that turn before delivery, so even a fast reply wakes the member there. */
export function prepareGroupPeerMailBinding(
  runtime: OrcaRuntimeService,
  sessionId: string | undefined
): (messageId: string) => Promise<void> {
  const captured = captureGroupPeerMailBinding(runtime, sessionId)
  if (!captured) {
    return () => Promise.resolve()
  }
  return async (messageId) => {
    ;(await captured)?.(messageId)
  }
}
