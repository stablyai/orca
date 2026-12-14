import { AgentStateDot, agentStateLabel } from '@/components/agent/status/AgentStateDot'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatSubagentState } from '../../../../../shared/native-chat/native-chat-types'
import { nativeChatSubagentDotState } from '../../../../../shared/native-chat/transcript/subagents/native-chat-subagent-dot-state'

/** The agents strip's status glyph, so a subagent reads the same on every surface. */
export function NativeChatSubagentStatusIcon({
  state,
  staticWorking = false
}: {
  state: NativeChatSubagentState
  staticWorking?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  if (staticWorking && state === 'working') {
    return (
      <span
        aria-label={agentStateLabel('working', t)}
        className="inline-flex h-2.5 w-2.5 shrink-0 items-center justify-center"
      >
        <span className="block size-1.5 rounded-full bg-agent-working" />
      </span>
    )
  }
  // The words beside it say the state; the glyph adds no tooltip of its own.
  return <AgentStateDot state={nativeChatSubagentDotState(state)} size="sm" title={null} />
}
