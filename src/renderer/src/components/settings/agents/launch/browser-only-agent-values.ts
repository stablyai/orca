import type { AgentLaunchSettingsSource } from '#shared/agent-launch/choices/agent-launch-settings'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { getTuiAgentDefaultEnv } from '#shared/agent-launch/choices/tui-agent-launch-defaults'
import { liftAgentPermissionArgs } from '#shared/agent-launch/permissions/tui-agent-permission-lift'

export type BrowserOnlyAgentValues = {
  agent: TuiAgent
  command?: string
  args?: string
  env: [name: string, value: string][]
}

// Permission flags are Orca's own defaults in older browser copies, not typed text.
function typedArgs(agent: TuiAgent, settings: AgentLaunchSettingsSource): string {
  return liftAgentPermissionArgs(agent, settings.agentDefaultArgs?.[agent] ?? '').args.trim()
}

/** Launch values typed in this browser that its host does not hold, so they no longer apply. */
export function browserOnlyAgentValues(
  agents: readonly TuiAgent[],
  browser: AgentLaunchSettingsSource,
  host: AgentLaunchSettingsSource | null
): BrowserOnlyAgentValues[] {
  return agents.flatMap((agent) => {
    const command = browser.agentCmdOverrides?.[agent]?.trim()
    const args = typedArgs(agent, browser)
    const defaults = getTuiAgentDefaultEnv(agent)
    const hostEnv = host?.agentDefaultEnv?.[agent]
    const env = Object.entries(browser.agentDefaultEnv?.[agent] ?? {}).filter(
      ([name, value]) => value !== defaults[name] && value !== hostEnv?.[name]
    )
    const values: BrowserOnlyAgentValues = {
      agent,
      ...(command && command !== host?.agentCmdOverrides?.[agent]?.trim() ? { command } : {}),
      ...(args && !(host && args === typedArgs(agent, host)) ? { args } : {}),
      env
    }
    return values.command || values.args || env.length ? [values] : []
  })
}
