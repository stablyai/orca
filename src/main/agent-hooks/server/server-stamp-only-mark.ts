import { payloadRestatesAllButTurnCompletion } from '../../../shared/agent-hook-listener/providers/claude/background-tasks/claude-owed-notification-expiry-timers'
import type { EnrichedAgentHookEventPayload } from './server-types'

/** Keep a stamp-only mark only when this store's own row differs from the new one in nothing but the stamp.
 *  Why: a relay marks against its own last row, which coalescing can keep from ever reaching this store. */
export function stampOnlyMark(
  mark: true | undefined,
  stored: EnrichedAgentHookEventPayload | undefined,
  next: EnrichedAgentHookEventPayload
): true | undefined {
  return mark &&
    stored !== undefined &&
    stored.stateStartedAt === next.stateStartedAt &&
    stored.worktreeId === next.worktreeId &&
    stored.terminalHandle === next.terminalHandle &&
    stored.providerSession?.id === next.providerSession?.id &&
    payloadRestatesAllButTurnCompletion(stored.payload, next.payload)
    ? true
    : undefined
}
