import { useMemo, type ReactNode } from 'react'
import {
  modRewrittenCall,
  modRewrittenResult,
  modToolOutput
} from '../../../../../shared/agent-session/mod-panes/mod-rewritten-props'
import { agentJournalToolCallLifecycle } from '../../../../../shared/agent-session/journal/agent-journal-tool-call-lifecycle'
import {
  isToolCallBlock,
  type NativeChatBlock,
  type NativeChatToolResultBlock
} from '../../../../../shared/native-chat/native-chat-types'
import { useNativeChatDisclosure } from '../messages/disclosure/native-chat-disclosure-store'
import { NativeChatModSite } from './NativeChatModSite'

/** Holds a rewritten call and result still, as an output keeps its full text by identity. */
function RewrittenTool<Result extends NativeChatToolResultBlock | undefined>({
  block,
  result,
  rewritten,
  children
}: {
  block: NativeChatBlock
  result: Result
  rewritten: Record<string, unknown> | null
  children: (block: NativeChatBlock, result: Result) => ReactNode
}): ReactNode {
  const call = useMemo(() => modRewrittenCall(block, rewritten), [block, rewritten])
  const shown = useMemo(() => modRewrittenResult(result, rewritten), [result, rewritten])
  return children(call, shown)
}

/** An opened call's output (`ToolResult`). */
export function NativeChatModToolResultSite({
  block,
  result,
  children
}: {
  block: NativeChatBlock
  result: NativeChatToolResultBlock
  children: (result: NativeChatToolResultBlock) => ReactNode
}): React.JSX.Element {
  const call = isToolCallBlock(block) ? block : null
  const callId = call?.callId ?? null
  const props = useMemo(() => {
    if (call === null || callId === null) {
      return null
    }
    const isErrored = result.isError === true
    return {
      tool_use_id: callId,
      tool: call.name,
      isErrored,
      ...modToolOutput(call.name, result, isErrored)
    }
  }, [call, callId, result])
  return (
    <NativeChatModSite component="ToolResult" instanceId={callId ?? ''} props={props}>
      {(rewritten) => (
        <RewrittenTool block={block} result={result} rewritten={rewritten}>
          {(_, shown) => children(shown)}
        </RewrittenTool>
      )}
    </NativeChatModSite>
  )
}

/** A tool call's row (`ToolUse`), which a mod may draw on, under or over. */
export function NativeChatModToolSite({
  block,
  result,
  disclosureKey,
  defaultOpen,
  children
}: {
  block: NativeChatBlock
  result: NativeChatToolResultBlock | undefined
  /** What the row remembers its open output under. */
  disclosureKey: string | undefined
  defaultOpen: boolean
  children: (block: NativeChatBlock, result: NativeChatToolResultBlock | undefined) => ReactNode
}): React.JSX.Element {
  const call = isToolCallBlock(block) ? block : null
  const callId = call?.callId ?? null
  const { open: isExpanded } = useNativeChatDisclosure(disclosureKey, defaultOpen)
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
      isExpanded,
      ...modToolOutput(call.name, result, isErrored || isInterrupted)
    }
  }, [call, callId, isExpanded, result])
  return (
    <NativeChatModSite component="ToolUse" instanceId={callId ?? ''} props={props}>
      {(rewritten) => (
        <RewrittenTool block={block} result={result} rewritten={rewritten}>
          {children}
        </RewrittenTool>
      )}
    </NativeChatModSite>
  )
}
