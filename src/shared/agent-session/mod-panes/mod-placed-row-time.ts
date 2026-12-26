import type { NativeChatMessage } from '../../native-chat/native-chat-types'
import { isNativeChatContextClear } from '../conversation-context/agent-session-context-clear'
import type { AgentSessionModPlacedRow } from './agent-session-mod-panes'

/** When a placed row belongs. The host knows unless its message went by before it listened, as
 *  after a resume; then a loaded message may still carry the id. Null when neither says. */
export function modPlacedRowTime(
  { at, afterUuid }: AgentSessionModPlacedRow,
  messages: readonly NativeChatMessage[]
): number | null {
  return (
    at ??
    (afterUuid === null
      ? null
      : (messages.find(({ id }) => id.includes(afterUuid))?.timestamp ?? null))
  )
}

/** Nothing older is left to load for a row placed before every message. A `/clear` hides what came
 *  before it, so such a row is hidden too. */
export function modRowsStartLoaded(
  messages: readonly NativeChatMessage[],
  { ready, hasOlder }: { ready: boolean; hasOlder: boolean }
): boolean {
  return ready && !hasOlder && !messages.some(isNativeChatContextClear)
}
