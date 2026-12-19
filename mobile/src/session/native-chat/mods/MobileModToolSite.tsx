import { useMemo, type ReactNode } from 'react'
import { agentJournalToolCallLifecycle } from '../../../../../src/shared/agent-session/journal/agent-journal-tool-call-lifecycle'
import {
  isToolCallBlock,
  type NativeChatBlock,
  type NativeChatToolResultBlock
} from '../../../../../src/shared/native-chat/native-chat-types'
import { MobileModSite } from './MobileModSite'

// Mods read a finished call's structured record, which the journal does not keep; a failed call's
// is its text, and a command's is its text under `stdout`.
function toolOutput(
  tool: string,
  result: NativeChatToolResultBlock | undefined,
  failed: boolean
): { output?: unknown } {
  if (!result || (!failed && tool !== 'Bash')) {
    return {}
  }
  return {
    output: failed ? result.output : { stdout: result.output, stderr: '', interrupted: false }
  }
}

/** A tool call's row (`ToolUse`), which a mod may draw on, under or over. */
export function MobileModToolSite({
  block,
  result,
  children
}: {
  block: NativeChatBlock
  result: NativeChatToolResultBlock | undefined
  children: ReactNode
}): React.JSX.Element {
  const call = isToolCallBlock(block) && block.callId ? block : null
  const props = useMemo(() => {
    if (!call) {
      return null
    }
    const lifecycle = agentJournalToolCallLifecycle(call)
    const isInterrupted = lifecycle === 'interrupted'
    const isErrored = lifecycle === 'failed' || (!isInterrupted && result?.isError === true)
    return {
      tool_use_id: call.callId,
      tool: call.name,
      input: call.input,
      isRunning: lifecycle === 'running',
      isErrored,
      isInterrupted,
      isExpanded: false,
      ...toolOutput(call.name, result, isErrored || isInterrupted)
    }
  }, [call, result])
  return (
    <MobileModSite component="ToolUse" instanceId={call?.callId ?? ''} props={props}>
      {() => children}
    </MobileModSite>
  )
}
