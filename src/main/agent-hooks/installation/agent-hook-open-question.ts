import { createHash } from 'node:crypto'
import { homedir, hostname } from 'node:os'
import {
  AGENT_HOOK_CONSENT_ACTIVE,
  isAgentHookConsentProfile,
  readAgentHookConsent,
  readAgentHookPrompt,
  type AgentHookConsentGlobalSettings
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { MANAGED_AGENT_HOOK_TARGETS } from '../../../shared/agent-hook-listener/configuration/managed-agent-hook-targets'
import type { AgentHookTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { isAgentStatusHooksEnabled } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { isTuiAgentEnabled } from '../../../shared/agent-launch/catalog/tui-agent-selection'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

export type OpenHookQuestionSettings = AgentHookConsentGlobalSettings &
  Partial<Pick<GlobalSettings, 'agentStatusHooksEnabled' | 'disabledTuiAgents'>>

/** The agents this host still has to ask about; empty for every profile that is not asked first. */
export function openHookQuestionAgents(
  settings: OpenHookQuestionSettings,
  active = AGENT_HOOK_CONSENT_ACTIVE
): AgentHookTarget[] {
  if (
    !isAgentHookConsentProfile(settings, active) ||
    !isAgentStatusHooksEnabled(settings) ||
    readAgentHookPrompt(settings) !== null
  ) {
    return []
  }
  return MANAGED_AGENT_HOOK_TARGETS.filter(
    (target) =>
      readAgentHookConsent(settings, target.agent) === null &&
      isTuiAgentEnabled(target.tuiAgent, settings.disabledTuiAgents)
  ).map((target) => target.agent)
}

/** The open question's id and agents, or null. Read from settings in memory: no file or agent is touched. */
export function readOpenHookQuestion(
  settings: OpenHookQuestionSettings,
  hostId: string,
  active = AGENT_HOOK_CONSENT_ACTIVE
): { id: string; agents: AgentHookTarget[] } | null {
  const agents = openHookQuestionAgents(settings, active)
  if (agents.length === 0) {
    return null
  }
  const digest = createHash('sha256')
    .update(`${hostId}\n${agents.join(',')}`)
    .digest('hex')
  return { id: `hq_${digest.slice(0, 12)}`, agents }
}

/** Keeps two hosts' question ids apart; a host with no published identity falls back to its account. */
export function hookQuestionHostId(installationId: string | undefined): string {
  return installationId ?? `${hostname()}:${homedir()}`
}
