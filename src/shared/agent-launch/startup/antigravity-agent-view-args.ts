import { findOptionOccurrence } from '../../cli/command-option-occurrence'
import {
  agentArgTerminatorIndex,
  agentRequiredValueOptions,
  insertBeforeAgentArgTerminator
} from '../../agent-session/options/launch/agent-session-option-agent-args'
import type { TuiAgent } from '../catalog/tui-agent'
import { getTuiAgentDetectCommands, TUI_AGENT_CONFIG } from '../catalog/tui-agent-config'
import { findAgentExecutableIndex, isAgentExecutableToken } from './agent-executable-args'
import { tokenizeStartupCommand, type AgentStartupShell } from './tui-agent-startup-shell'

const ANTIGRAVITY_SETTINGS_FLAGS = ['--settings', '-settings'] as const
const DISABLE_AGENT_VIEW_JSON = '{"agentViewOnStart":false}'

function hasSettingsFlag(tokens: readonly string[]): boolean {
  const required = agentRequiredValueOptions('antigravity')
  return (
    findOptionOccurrence(tokens, ANTIGRAVITY_SETTINGS_FLAGS, true, required, 0, 'required') !== null
  )
}

/** Disable agy 1.6+ Agent View on Start for this launch only so post-start prompts land in the composer. */
export function applyAntigravityAgentViewSuppression(
  agent: TuiAgent,
  tokens: string[],
  override: string | undefined,
  shell: AgentStartupShell,
  suppress: boolean | undefined
): string[] {
  // cmd and PowerShell cannot pass inline JSON intact; there the readiness scanner guard alone applies.
  if (agent !== 'antigravity' || !suppress || shell !== 'posix') {
    return tokens
  }
  if (override) {
    const parsedOverride = tokenizeStartupCommand(override, shell)
    if (!parsedOverride.ok) {
      return tokens
    }
    const executables = getTuiAgentDetectCommands(TUI_AGENT_CONFIG.antigravity)
    const executableIndex = findAgentExecutableIndex(parsedOverride.tokens, shell, (token) =>
      isAgentExecutableToken(token, executables)
    )
    const overrideAgentTokens =
      executableIndex === -1
        ? parsedOverride.tokens
        : parsedOverride.tokens.slice(executableIndex + 1)
    if (
      agentArgTerminatorIndex('antigravity', overrideAgentTokens) < overrideAgentTokens.length ||
      hasSettingsFlag(overrideAgentTokens)
    ) {
      return tokens
    }
  }
  if (hasSettingsFlag(tokens)) {
    return tokens
  }
  return insertBeforeAgentArgTerminator('antigravity', tokens, [
    '--settings',
    DISABLE_AGENT_VIEW_JSON
  ])
}
