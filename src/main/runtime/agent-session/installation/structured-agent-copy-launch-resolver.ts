import { safeClaudeCopyEnv } from '../../../claude-accounts/profiles/routing/claude-copy-account-env'
import {
  applyAgentCopy,
  applyAgentCopyById,
  findAgentCopy,
  type AgentCopySettings
} from '#shared/agent-launch/catalog/agent-copies'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import {
  resolveStructuredAgentCommandAsync,
  type StructuredAgentCommandSettings
} from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import { structuredAgentConfiguredArgs } from '../../../native-chat/agent-launch/structured-agent-configured-args'
import type { StructuredAgentCopyLaunch } from './structured-agent-session-runtime-contract'

/** What the copy resolution reads from the runtime host: its settings and its account overlay. */
export type StructuredAgentCopyLaunchHost<S> = {
  requireStore(): { getSettings(): S }
  structuredAgentLaunchEnv(agent: TuiAgent, settings: S): Record<string, string>
}

/** A chat founded as `copyId` runs on the copy's settings; null when the copy is gone or names another agent. */
export function resolveStructuredAgentCopyLaunch<
  S extends AgentCopySettings &
    StructuredAgentCommandSettings &
    Parameters<typeof structuredAgentConfiguredArgs>[1]
>(
  host: StructuredAgentCopyLaunchHost<S>,
  agent: string,
  copyId: string
): StructuredAgentCopyLaunch | null {
  const settings = host.requireStore().getSettings()
  const copy = findAgentCopy(settings, copyId)
  if (!copy || copy.agent !== agent) {
    return null
  }
  const copied = applyAgentCopy(
    settings,
    copy.agent === 'claude' && copy.env ? { ...copy, env: safeClaudeCopyEnv(copy.env) } : copy
  )
  return {
    launchEnv: host.structuredAgentLaunchEnv(copy.agent, copied),
    commandSettings: copied,
    launchArgs: structuredAgentConfiguredArgs(copy.agent, copied),
    // The copy's program, resolved as the agent's own Command setting is.
    resolveCommand: (options) => resolveStructuredAgentCommandAsync(copy.agent, copied, options)
  }
}

/** The runtime as a launch of `copyId` reads it: its settings with the copy applied. */
export function agentCopySettingsRuntime<S extends AgentCopySettings>(
  runtime: { requireStore(): { getSettings(): S } },
  copyId: string | undefined
): { requireStore(): { getSettings(): S } } {
  return copyId
    ? {
        requireStore: () => ({
          getSettings: () => applyAgentCopyById(runtime.requireStore().getSettings(), copyId)
        })
      }
    : runtime
}
