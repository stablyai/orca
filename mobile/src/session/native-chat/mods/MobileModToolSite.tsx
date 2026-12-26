import { useMemo, type ReactNode } from 'react'
import { agentJournalToolCallLifecycle } from '../../../../../src/shared/agent-session/journal/agent-journal-tool-call-lifecycle'
import {
  isToolCallBlock,
  type NativeChatToolCallBlock,
  type NativeChatToolResultBlock
} from '../../../../../src/shared/native-chat/native-chat-types'
import {
  modRewrittenCall,
  modRewrittenResult,
  modToolOutput
} from '../../../../../src/shared/agent-session/mod-panes/mod-rewritten-props'
import { MobileModSite } from './MobileModSite'

type ToolBlock = NativeChatToolCallBlock | NativeChatToolResultBlock

function RewrittenTool({
  block,
  result,
  rewritten,
  children
}: {
  block: ToolBlock
  result: NativeChatToolResultBlock | undefined
  rewritten: Record<string, unknown> | null
  children: (block: ToolBlock, result: NativeChatToolResultBlock | undefined) => ReactNode
}): ReactNode {
  const call = useMemo(() => modRewrittenCall(block, rewritten), [block, rewritten])
  const shown = useMemo(() => modRewrittenResult(result, rewritten), [result, rewritten])
  return children(call, shown)
}

/** A tool call's row (`ToolUse`), which a mod may draw on, under or over. */
export function MobileModToolSite({
  block,
  result,
  children
}: {
  block: ToolBlock
  result: NativeChatToolResultBlock | undefined
  children: (block: ToolBlock, result: NativeChatToolResultBlock | undefined) => ReactNode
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
      ...modToolOutput(call.name, result, isErrored || isInterrupted)
    }
  }, [call, result])
  return (
    <MobileModSite component="ToolUse" instanceId={call?.callId ?? ''} props={props}>
      {(rewritten) => (
        <RewrittenTool block={block} result={result} rewritten={rewritten}>
          {children}
        </RewrittenTool>
      )}
    </MobileModSite>
  )
}
