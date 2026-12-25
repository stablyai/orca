import type {
  AgentStatusEntry,
  AgentType
} from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentCompletionStatusSnapshot } from '../../agent-completion/agent-completion-coordinator-types'
import type { TerminalAgent } from '../../../../../../shared/agent-status/identity/terminal-agent'

export type CommandInferredPaneAgent = {
  commandInferredPaneAgent: TerminalAgent | null
  pendingShellCommandLine: string
  pendingShellCommandCursor: number
  commandInferredPaneAgentGeneration: number
  resetPendingShellCommandLine: () => void
  rememberCommandInferredPaneAgent: () => void
  clearCommandInferredPaneAgent: () => void
  clearCommandInferredPaneAgentAfterPtySideEffects: () => void
  appendPendingShellCommandInput: (text: string) => void
  deletePendingShellCommandWord: () => void
  cancelSuspendedShellCommandInference: () => void
  deletePendingShellCommandCharacter: () => void
  deletePendingShellCommandCharacterAtCursor: () => void
  movePendingShellCommandCursor: (delta: number) => void
  consumeShellCommandCsiSequence: (data: string, index: number) => number | null
  getLivePaneAgentTitle: () => string | null
  isFreshActivePaneAgentEntry: (entry: AgentStatusEntry | undefined) => entry is AgentStatusEntry
  shouldSuppressTitleCompletionForFreshHook: (
    title: string,
    activeHookStatus: AgentStatusEntry | undefined
  ) => boolean
  pendingSuppressedTitleSideEffects: { title: string; agentType: AgentType | undefined } | null
  clearSuppressedTitleSideEffects: () => void
  applyAgentCompletionSideEffects: (title: string, agentType: AgentType | undefined) => void
  preserveSuppressedTitleSideEffects: (title: string, activeHookStatus: AgentStatusEntry) => void
  handleAgentHookTerminalLifecycle: (payload: AgentCompletionStatusSnapshot) => void
  unregisterAgentHookTerminalLifecycle: () => void
  hasFreshPaneAgentSurface: () => boolean
}
