import type { NativeChatMessage } from '../../native-chat/native-chat-types'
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
