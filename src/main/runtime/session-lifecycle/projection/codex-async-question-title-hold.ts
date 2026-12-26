import { agentStatusAuthorityObservedAt } from '../../../../shared/agent-status/contracts/agent-status-freshness'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import { CODEX_ASYNC_QUESTION_TOOL } from '../../../../shared/native-chat/input/questions/codex-async-question-input'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'

export function isCodexAsyncQuestionOpen(
  row: Pick<AgentStatusEntry, 'state' | 'toolName' | 'interactivePrompt'>
): boolean {
  return (
    row.state === 'waiting' &&
    row.toolName === CODEX_ASYNC_QUESTION_TOOL &&
    row.interactivePrompt != null
  )
}

/** Codex's title stays working while its async question waits; only the hook sees the question. */
export function codexAsyncQuestionOutlivesWorkingTitle(
  status: AgentStatusEntry,
  pty: RuntimePtyWorktreeRecord
): boolean {
  return (
    isCodexAsyncQuestionOpen(status) &&
    pty.lastAgentStatus === 'working' &&
    agentStatusAuthorityObservedAt(status) > (pty.providerGenerationResetAtEpochMs ?? 0)
  )
}
