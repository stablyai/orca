import type { GlobalSettings } from '../../settings/global-settings-types'
import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'
import { isTuiAgentEnabled } from '../../agent-launch/catalog/tui-agent-selection'
import { isAgentHookInstallAllowed } from './agent-hook-consent'

export type AgentStatusHooksSettings =
  | Partial<
      Pick<
        GlobalSettings,
        | 'agentStatusHooksEnabled'
        | 'disabledTuiAgents'
        | 'agentHookConsent'
        | 'agentHookAdmission'
        | 'agentHookPrompt'
      >
    >
  | null
  | undefined

// Why shared: the CLI compiles shared/ itself, so its per-launch Codex preflight needs no out/main entry.
export function isAgentStatusHooksEnabled(
  settings: Partial<Pick<GlobalSettings, 'agentStatusHooksEnabled'>> | null | undefined
): boolean {
  return settings?.agentStatusHooksEnabled !== false
}

/** The user's switches only, without this computer's consent: for panes whose host installs its own hooks. */
export function isAgentStatusHooksSwitchedOnForAgent(
  settings: AgentStatusHooksSettings,
  agent: TuiAgent
): boolean {
  return (
    isAgentStatusHooksEnabled(settings) && isTuiAgentEnabled(agent, settings?.disabledTuiAgents)
  )
}

// Turning an agent off removes its hooks. Every automatic install must honor that switch, and a
// profile that is asked first must have said yes for this agent.
export function isAgentStatusHooksEnabledForAgent(
  settings: AgentStatusHooksSettings,
  agent: TuiAgent
): boolean {
  return (
    isAgentStatusHooksSwitchedOnForAgent(settings, agent) &&
    isAgentHookInstallAllowed(settings, agent)
  )
}
