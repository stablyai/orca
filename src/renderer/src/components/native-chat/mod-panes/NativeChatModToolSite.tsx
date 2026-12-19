import { useMemo, type ReactNode } from 'react'
import { agentJournalToolCallLifecycle } from '../../../../../shared/agent-session/journal/agent-journal-tool-call-lifecycle'
import {
  isToolCallBlock,
  type NativeChatBlock,
  type NativeChatToolResultBlock
} from '../../../../../shared/native-chat/native-chat-types'
import { NativeChatModSite } from './NativeChatModSite'

/** A tool call's row (`ToolUse`), which a mod may draw on, under or over. */
export function NativeChatModToolSite({
  block,
  result,
  children
}: {
  block: NativeChatBlock
  result: NativeChatToolResultBlock | undefined
  children: ReactNode
}): React.JSX.Element {
  const call = isToolCallBlock(block) ? block : null
  const callId = call?.callId ?? null
  const props = useMemo(() => {
    if (call === null || callId === null) {
      return null
    }
    const lifecycle = agentJournalToolCallLifecycle(call)
    const isInterrupted = lifecycle === 'interrupted'
    const isErrored = lifecycle === 'failed' || (!isInterrupted && result?.isError === true)
    return {
      tool_use_id: callId,
      tool: call.name,
      input: call.input,
      isRunning: lifecycle === 'running',
      isErrored,
      isInterrupted,
      isExpanded: false,
      // A finished call's `output` is the tool's structured record, which the journal does not
      // keep; only the text of one that failed has the shape mods expect.
      ...((isErrored || isInterrupted) && result ? { output: result.output } : {})
    }
  }, [call, callId, result])
  return (
    <NativeChatModSite component="ToolUse" instanceId={callId ?? ''} props={props}>
      {() => children}
    </NativeChatModSite>
  )
}
