import type { NativeChatLiveLine } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-live-line'
import { NativeChatTurnActivityLine } from '../../messages/reasoning/NativeChatTurnActivityLine'
import { NativeChatAwaitingInputRow } from '../../prompts/NativeChatAwaitingInputRow'
import { useClaudeSendReceived } from '../../session/structured/delivery/claude-send-receipts'

type LineContext = Parameters<typeof NativeChatTurnActivityLine>[0]['context']

const WORKING: NativeChatLiveLine = {
  thinking: false,
  stopping: false,
  activityText: null,
  reasoning: null
}

/** What draws under the transcript: the live turn's line, a prompt still owed, or nothing. */
export function NativeChatTranscriptTail({
  line,
  row,
  heldSendKey,
  context
}: {
  line: NativeChatLiveLine | null
  row: 'awaiting-input' | 'activity' | null
  heldSendKey?: string
  context?: LineContext
}): React.JSX.Element | null {
  if (line) {
    return <NativeChatTurnActivityLine line={line} context={context} />
  }
  if (row === 'awaiting-input') {
    return <NativeChatAwaitingInputRow subject={null} pending />
  }
  return heldSendKey === undefined ? null : (
    <ReceivedSendWorkingLine sendKey={heldSendKey} context={context} />
  )
}

/** The usual working line from Claude's receipt for the send whose "Sending…" held it back; only
 *  this line and that row wake on the receipt. */
function ReceivedSendWorkingLine({
  sendKey,
  context
}: {
  sendKey: string
  context?: LineContext
}): React.JSX.Element | null {
  return useClaudeSendReceived(sendKey) ? (
    <NativeChatTurnActivityLine line={WORKING} context={context} />
  ) : null
}
