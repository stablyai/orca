/** Legacy creation owns both the startup terminal and prompt delivery. */

import type {
  AgentLaunchPrompt,
  AgentLaunchPromptDisposal,
  AgentLaunchResult,
  AgentLaunchModeReceipt
} from '../../shared/agent-launch/contracts/agent-launch-intent'
import { agentPromptRidesLaunchCommand } from '../../shared/agent-launch/startup/tui-agent-startup'
import type { AgentLaunchExecution, AgentLaunchLegacyHostExecution } from './agent-launch-execution'

import {
  HANDED_TO_TERMINAL,
  launchCommandPrompt,
  launchDraftText,
  promptReceipt
} from './agent-launch-prompt-delivery'

/** What a created workspace reports beside its surface; the client re-asks with setup the host skipped. */
export function createdWorkspaceReport(
  placed: Pick<AgentLaunchResult, 'warning' | 'warningDetails' | 'setupTrustMismatch'>
): Pick<AgentLaunchResult, 'warning' | 'warningDetails' | 'setupTrustMismatch'> {
  const { warning, warningDetails } = placed
  return {
    // The pair travels together: details never outlive the warning they describe.
    ...(warning ? { warning, ...(warningDetails ? { warningDetails } : {}) } : {}),
    ...(placed.setupTrustMismatch ? { setupTrustMismatch: placed.setupTrustMismatch } : {})
  }
}

/** No returned agent may mean deferred activation; creating another risks a duplicate. */
export class AgentLaunchStartupAgentNotCreatedError extends Error {
  readonly worktreeId: string

  constructor(worktreeId: string) {
    super('agent_launch_startup_agent_not_created')
    this.name = 'AgentLaunchStartupAgentNotCreatedError'
    this.worktreeId = worktreeId
  }
}

export function createLaunchPromptInputs(
  execution: AgentLaunchExecution,
  mode: AgentLaunchModeReceipt['mode']
): { startupPrompt?: string; startupDraft?: string; legacyPrompt?: AgentLaunchPrompt } {
  if (execution.promptPolicy !== 'legacy-host') {
    const startupPrompt = launchCommandPrompt(execution.intent, mode)
    if (startupPrompt) {
      return { startupPrompt }
    }
    const startupDraft = mode === 'terminal' ? launchDraftText(execution.intent) : undefined
    return startupDraft ? { startupDraft } : {}
  }
  return execution.intent.prompt ? { legacyPrompt: execution.intent.prompt } : {}
}

export function assertLegacyHostTarget(execution: AgentLaunchLegacyHostExecution): void {
  if (execution.intent.target.kind !== 'create-worktree') {
    throw new Error('agent_launch_legacy_prompt_policy_requires_terminal_create')
  }
}

export function legacyHostCreateResult(
  execution: AgentLaunchLegacyHostExecution,
  placed: {
    worktreeId: string
    startupTerminalHandle: string | undefined
    startupTerminalPaneKey?: string
    warning?: string
    warningDetails?: AgentLaunchResult['warningDetails']
    setupTrustMismatch?: AgentLaunchResult['setupTrustMismatch']
  },
  receipt: AgentLaunchModeReceipt
): AgentLaunchResult {
  if (!placed.startupTerminalHandle) {
    throw new AgentLaunchStartupAgentNotCreatedError(placed.worktreeId)
  }
  const { intent } = execution
  return {
    outcome: {
      kind: 'terminal',
      handle: placed.startupTerminalHandle,
      ...(placed.startupTerminalPaneKey ? { paneKey: placed.startupTerminalPaneKey } : {})
    },
    worktreeId: placed.worktreeId,
    receipt,
    ...createdWorkspaceReport(placed),
    ...promptReceipt(intent, legacyCreatePromptDisposal(intent))
  }
}

/** Post-start sends are unawaited, so report unconfirmed to prevent duplicate delivery. */
function legacyCreatePromptDisposal(
  intent: AgentLaunchLegacyHostExecution['intent']
): AgentLaunchPromptDisposal {
  if (intent.prompt?.delivery !== 'submit') {
    return { outcome: 'not-delivered' }
  }
  return agentPromptRidesLaunchCommand(intent.agent)
    ? HANDED_TO_TERMINAL
    : { outcome: 'unconfirmed' }
}
