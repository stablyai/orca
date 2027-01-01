import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import type { useNativeChatTranscriptSlots } from '../../conversation/slots/use-native-chat-transcript-slots'
import { NativeChatAwaitingInputRow } from '../../prompts/NativeChatAwaitingInputRow'
import type { NativeChatTranscriptRowContext } from '../rows/NativeChatTranscriptRow'
import { NativeChatSwitchingAccountsLine } from './NativeChatSwitchingAccountsLine'
import { NativeChatLiveLineSpace, NativeChatTurnActivityLine } from './NativeChatTurnActivityLine'

/** What stands under the turn's rows: its live line, the wait for an answer, or that line's space. */
export function NativeChatTranscriptTailLine({
  transcript,
  awaitsInput,
  agent,
  above,
  context
}: {
  transcript: Pick<ReturnType<typeof useNativeChatTranscriptSlots>, 'liveLine' | 'keepsLineSpace'>
  awaitsInput: boolean
  /** Null in a subagent's view. */
  agent: AgentType | null
  above: NativeChatTranscriptSlot | undefined
  context: NativeChatTranscriptRowContext
}): React.JSX.Element {
  if (transcript.liveLine) {
    return <NativeChatTurnActivityLine line={transcript.liveLine} context={context} above={above} />
  }
  if (awaitsInput) {
    return <NativeChatAwaitingInputRow subject={null} pending />
  }
  return (
    <NativeChatSwitchingAccountsLine agent={agent}>
      {transcript.keepsLineSpace ? <NativeChatLiveLineSpace above={above} /> : null}
    </NativeChatSwitchingAccountsLine>
  )
}
