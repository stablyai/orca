import { normalizeAgentHookWriteTarget, parseAgentHookAdmission } from './agent-hook-consent'
import type { GlobalSettings } from '../../settings/global-settings-types'
import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'
import { isTuiAgentEnabled } from '../../agent-launch/catalog/tui-agent-selection'

export type AgentStatusHooksSettings =
  | Partial<
      Pick<GlobalSettings, 'agentStatusHooksEnabled' | 'disabledTuiAgents' | 'agentHookAdmission'>
    >
  | null
  | undefined

// Why shared: the CLI compiles shared/ itself, so its per-launch Codex preflight needs no out/main entry.
export function isAgentStatusHooksEnabled(
  settings: Partial<Pick<GlobalSettings, 'agentStatusHooksEnabled'>> | null | undefined
): boolean {
  return settings?.agentStatusHooksEnabled !== false
}

// Why: turning an agent off removes its hooks, so any install that reads only the global switch writes them back.
export function isAgentStatusHooksEnabledForAgent(
  settings: AgentStatusHooksSettings,
  agent: TuiAgent
): boolean {
  if (
    !isAgentStatusHooksEnabled(settings) ||
    !isTuiAgentEnabled(agent, settings?.disabledTuiAgents)
  ) {
    return false
  }
  const admission = parseAgentHookAdmission(settings?.agentHookAdmission)
  if (!admission) {
    return true
  }
  const target = normalizeAgentHookWriteTarget(agent)
  return (
    admission.phase !== 'waiting' &&
    (target === null ||
      target === agent ||
      isTuiAgentEnabled(target, settings?.disabledTuiAgents)) &&
    (!admission.selectedHookIds || (target !== null && admission.selectedHookIds.includes(target)))
  )
}
