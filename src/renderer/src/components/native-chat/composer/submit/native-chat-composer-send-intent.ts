import type { AgentPickerSurface } from '../../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { StructuredAgentSessionSendRequest } from '../../session/structured/delivery/structured-agent-session-send-slot'

/** How one send goes: `alternate` does the other thing than the follow-up setting; `launchSurface` pins an Agent Launch destination. */
export type NativeChatComposerSendIntent = Pick<StructuredAgentSessionSendRequest, 'alternate'> & {
  launchSurface?: AgentPickerSurface
}
