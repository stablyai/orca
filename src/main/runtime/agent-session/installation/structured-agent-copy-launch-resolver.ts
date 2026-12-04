import {
  applyAgentCopy,
  findAgentCopy,
  type AgentCopySettings
} from '../../../../shared/agent-launch/catalog/agent-copies'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import {
  resolveStructuredAgentCommandAsync,
  type StructuredAgentCommandSettings
} from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import { structuredAgentConfiguredArgs } from '../../../native-chat/agent-launch/structured-agent-configured-args'
import type { StructuredAgentCopyLaunch } from './structured-agent-session-runtime-contract'

/** A chat founded as `copyId` runs on the copy's settings; null when the copy is gone or names another agent. */
export function resolveStructuredAgentCopyLaunch<
  S extends AgentCopySettings &
    StructuredAgentCommandSettings &
    Parameters<typeof structuredAgentConfiguredArgs>[1]
>(
  settings: S,
  agent: string,
  copyId: string,
  launchEnv: (agent: TuiAgent, settings: S) => Record<string, string>
): StructuredAgentCopyLaunch | null {
  const copy = findAgentCopy(settings, copyId)
  if (!copy || copy.agent !== agent) {
    return null
  }
  const copied = applyAgentCopy(settings, copy)
  return {
    launchEnv: launchEnv(copy.agent, copied),
    commandSettings: copied,
    launchArgs: structuredAgentConfiguredArgs(copy.agent, copied),
    // The copy's program, resolved as the agent's own Command setting is.
    resolveCommand: (options) => resolveStructuredAgentCommandAsync(copy.agent, copied, options)
  }
}
