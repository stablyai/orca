import { useMemo, type ReactNode } from 'react'
import { agentJournalToolCallLifecycle } from '../../../../../shared/agent-session/journal/agent-journal-tool-call-lifecycle'
import {
  isToolCallBlock,
  type NativeChatBlock,
  type NativeChatToolResultBlock
} from '../../../../../shared/native-chat/native-chat-types'
import { useNativeChatDisclosure } from '../messages/disclosure/native-chat-disclosure-store'
import { NativeChatModSite } from './NativeChatModSite'

// Mods read a finished call's structured record, which the journal does not keep; a failed call's
// is its text, and a command's is its text under `stdout`.
function modToolOutput(
  tool: string,
  result: NativeChatToolResultBlock | undefined,
  failed: boolean
): { output?: unknown } {
  if (!result) {
    return {}
  }
  if (failed) {
    return { output: result.output }
  }
  return tool === 'Bash'
    ? { output: { stdout: result.output, stderr: '', interrupted: false } }
    : {}
}

/** An opened call's output (`ToolResult`). */
export function NativeChatModToolResultSite({
  block,
  result,
  children
}: {
  block: NativeChatBlock
  result: NativeChatToolResultBlock
  children: ReactNode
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
      {() => children}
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
  children: ReactNode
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
      {() => children}
    </NativeChatModSite>
  )
}
