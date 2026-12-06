import {
  AGENT_STATUS_STALE_AFTER_MS,
  isAgentStatusFresh as isExplicitAgentStatusFresh
} from '../../../../../../shared/agent-status/contracts/agent-status-freshness'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import {
  isAskUserQuestionTool,
  isClaudePermissionApprovalInput,
  isPassiveTerminalReport,
  isPotentialQuestionAnsweredSubmitInput,
  isQuestionAnsweredSubmitInput,
  type AgentQuestionAnsweredInferenceRequest
} from '../../../../../../shared/agent-status/lifecycle/agent-question-answered-intent'
import {
  CODEX_ASYNC_QUESTION_TOOL,
  isCodexSkipQuestionInput
} from '../../../../../../shared/native-chat/input/questions/codex-async-question-input'

export type AgentQuestionAnsweredInference = {
  observeSentTerminalInput(data: string): void
}

type AgentQuestionAnsweredInferenceDeps = {
  paneKey: string
  getStatusEntry: () => AgentStatusEntry | undefined
  inferQuestionAnswered: (
    request: AgentQuestionAnsweredInferenceRequest
  ) => boolean | Promise<boolean> | void
  now?: () => number
}

type AnsweredWait = 'question' | 'codex-skip' | 'claude-permission'

function inferQuestionAnsweredFromEntry(
  deps: AgentQuestionAnsweredInferenceDeps,
  entry: AgentStatusEntry | undefined,
  /** Codex async questions resolve only by skip; their answers arrive as hooks. */
  wait: AnsweredWait = 'question'
): boolean {
  const now = deps.now ?? Date.now
  if (
    !entry ||
    entry.state !== 'waiting' ||
    !answersWait(entry, wait) ||
    !isExplicitAgentStatusFresh(entry, now(), AGENT_STATUS_STALE_AFTER_MS)
  ) {
    return false
  }
  void deps.inferQuestionAnswered({
    paneKey: deps.paneKey,
    baselineUpdatedAt: entry.updatedAt,
    baselineStateStartedAt: entry.stateStartedAt,
    baselinePrompt: entry.prompt,
    baselineAgentType: entry.agentType,
    ...(wait === 'codex-skip' ? { codexSkip: true as const } : {}),
    ...(wait === 'claude-permission' ? { claudePermissionApproval: true as const } : {})
  })
  return true
}

function answersWait(entry: AgentStatusEntry, wait: AnsweredWait): boolean {
  switch (wait) {
    case 'codex-skip':
      return entry.agentType === 'codex' && entry.toolName === CODEX_ASYNC_QUESTION_TOOL
    case 'question':
      return entry.agentType === 'claude' && isAskUserQuestionTool(entry.toolName)
    case 'claude-permission':
      // Main narrows this to PermissionRequest waits; the entry does not carry the hook name.
      return entry.agentType === 'claude' && !isAskUserQuestionTool(entry.toolName)
  }
}

/** Notify direct-runtime answer surfaces such as native chat; revalidate fresh baseline so a racing hook prevents fallback IPC. */
export function inferQuestionAnsweredFromCurrentStatus(
  deps: AgentQuestionAnsweredInferenceDeps
): boolean {
  return inferQuestionAnsweredFromEntry(deps, deps.getStatusEntry())
}

/** Claude emits no hook when an AskUserQuestion is answered or a permission approved; infer from
 *  submit input and let main revalidate against racing hooks. */
export function createAgentQuestionAnsweredInference({
  paneKey,
  getStatusEntry,
  inferQuestionAnswered,
  now = () => Date.now()
}: AgentQuestionAnsweredInferenceDeps): AgentQuestionAnsweredInference {
  const deps = { paneKey, getStatusEntry, inferQuestionAnswered, now }
  // The Claude wait (by its start) that has already seen a key: after arrows, j/k, a rebind or Esc,
  // Enter or 1 may be No or feedback text, so only a dialog's first key can be read as Yes.
  let touchedWaitStartedAt: number | null = null
  const touch = (entry: AgentStatusEntry | undefined): void => {
    if (entry?.state === 'waiting' && entry.agentType === 'claude') {
      touchedWaitStartedAt = entry.stateStartedAt
    }
  }
  return {
    observeSentTerminalInput(data) {
      // Codex's skip removes an async question in the TUI only; no hook or transcript line reports it.
      if (isCodexSkipQuestionInput(data)) {
        inferQuestionAnsweredFromEntry(deps, getStatusEntry(), 'codex-skip')
        return
      }
      if (isPassiveTerminalReport(data)) {
        return
      }
      // Ordinary input skips prompt JSON parsing; it only marks a Claude wait as touched.
      if (!isPotentialQuestionAnsweredSubmitInput(data)) {
        touch(getStatusEntry())
        return
      }
      const entry = getStatusEntry()
      if (!entry) {
        return
      }
      if (entry.agentType === 'claude' && !isAskUserQuestionTool(entry.toolName)) {
        if (
          touchedWaitStartedAt !== entry.stateStartedAt &&
          isClaudePermissionApprovalInput(data)
        ) {
          inferQuestionAnsweredFromEntry(deps, entry, 'claude-permission')
        }
        touch(entry)
        return
      }
      if (!isQuestionAnsweredSubmitInput(data, entry.interactivePrompt)) {
        return
      }
      inferQuestionAnsweredFromEntry(deps, entry)
    }
  }
}
