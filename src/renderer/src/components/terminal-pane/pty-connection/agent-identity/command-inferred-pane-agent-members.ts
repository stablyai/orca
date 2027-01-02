import type { AgentStatusEntry, AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type { AgentCompletionStatusSnapshot } from '../../agent-completion/agent-completion-coordinator-types'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import type { TypedShellCommand } from './typed-shell-command'

export type CommandInferredPaneAgent = {
  commandInferredPaneAgent: TerminalAgent | null
  typedCommand: TypedShellCommand
  commandInferredPaneAgentGeneration: number
  rememberCommandInferredPaneAgent: () => void
  clearCommandInferredPaneAgent: () => void
  clearCommandInferredPaneAgentAfterPtySideEffects: () => void
  cancelSuspendedShellCommandInference: () => void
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
