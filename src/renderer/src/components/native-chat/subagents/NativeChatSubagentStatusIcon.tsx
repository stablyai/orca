import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import type { NativeChatSubagentState } from '../../../../../shared/native-chat/native-chat-types'
import { nativeChatSubagentDotState } from '../../../../../shared/native-chat/transcript/subagents/native-chat-subagent-dot-state'

/** The agents strip's status glyph, so a subagent reads the same on every surface. */
export function NativeChatSubagentStatusIcon({
  state
}: {
  state: NativeChatSubagentState
}): React.JSX.Element {
  // The words beside it say the state; the glyph adds no tooltip of its own.
  return <AgentStateDot state={nativeChatSubagentDotState(state)} size="sm" title={null} />
}
