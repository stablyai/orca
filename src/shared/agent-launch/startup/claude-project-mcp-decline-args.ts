import { editAgentChoiceSettings } from '../choices/agent-choice-settings'
import type { TuiAgent } from '../catalog/tui-agent'
import {
  quoteStartupArg,
  resolveStartupShell,
  tokenizeStartupCommand,
  type AgentStartupShell
} from './tui-agent-startup-shell'

/**
 * Claude's launch arguments with `servers` declined for this launch only, through the one
 * `--settings` it reads (merged into the user's inline settings, as fast mode is). Unchanged when
 * there is nothing to decline or the user's `--settings` names a file.
 */
export function withDeclinedProjectMcpServers<
  I extends {
    agent: TuiAgent
    agentArgs: string | null
    platform: NodeJS.Platform
    shell: AgentStartupShell | undefined
  }
>(inputs: I, servers: readonly string[]): I {
  if (
    servers.length === 0 ||
    (inputs.agent !== 'claude' && inputs.agent !== 'claude-agent-teams')
  ) {
    return inputs
  }
  const shell = resolveStartupShell(inputs.platform, inputs.shell)
  const tokenized = tokenizeStartupCommand(inputs.agentArgs ?? '', shell)
  const edited =
    tokenized.ok &&
    editAgentChoiceSettings(inputs.agent, ['--settings'], tokenized.tokens, (settings) => {
      if (settings.enableAllProjectMcpServers === true) {
        return settings
      }
      const enabled = Array.isArray(settings.enabledMcpjsonServers)
        ? settings.enabledMcpjsonServers
        : []
      const declined = Array.isArray(settings.disabledMcpjsonServers)
        ? settings.disabledMcpjsonServers
        : []
      const added = servers.filter((name) => !enabled.includes(name) && !declined.includes(name))
      return { ...settings, disabledMcpjsonServers: [...declined, ...added] }
    })
  return edited
    ? { ...inputs, agentArgs: edited.map((token) => quoteStartupArg(token, shell)).join(' ') }
    : inputs
}
