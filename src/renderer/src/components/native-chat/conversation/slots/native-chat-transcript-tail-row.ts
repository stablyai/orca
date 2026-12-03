import type { NativeChatAwaitingInput } from '../../../../../../shared/native-chat/transcript/turns/native-chat-terminal-turn'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { nativeChatLiveLineWaitingFor } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-live-line'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import type { NativeChatDeliveryNotice } from '../../messages/rows/NativeChatMessageRow'

/** The transcript's last line, and the agent it names until the turn's first output. */
export function transcriptTailRow(
  isWorking: boolean,
  awaitingInput: NativeChatAwaitingInput | null,
  input: {
    rows: readonly Pick<NativeChatMessage, 'id' | 'role'>[]
    deliveryNotices: ReadonlyMap<string, NativeChatDeliveryNotice> | undefined
    inSubagent: boolean
    agent: AgentType
    thinking: boolean
    activityText: string | null | undefined
  }
): { tailRow: 'awaiting-input' | 'activity' | null; waitingFor: string | null } {
  if (awaitingInput === 'unshown') {
    return { tailRow: 'awaiting-input', waitingFor: null }
  }
  const newest = input.rows.at(-1)
  // As t3code's isSendBusy: a send the host has not taken yet already works the chat.
  const sendBusy =
    !input.inSubagent && newest !== undefined && input.deliveryNotices?.get(newest.id)?.sending
  if ((!isWorking && !sendBusy) || awaitingInput !== null) {
    return { tailRow: null, waitingFor: null }
  }
  const waitingFor = input.inSubagent
    ? null
    : nativeChatLiveLineWaitingFor(structuredAgentLabel(input.agent), {
        shownRows: input.rows,
        thinking: input.thinking,
        activityText: input.activityText
      })
  return { tailRow: 'activity', waitingFor }
}
