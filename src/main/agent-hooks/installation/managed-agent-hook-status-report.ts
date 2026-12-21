import {
  isAgentHookConsentProfile,
  isAgentHookInstallAllowed,
  isLocalAgentStatusHooksEnabled,
  readAgentHookPrompt,
  type AgentHookConsentGlobalSettings
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { isAgentStatusHooksEnabled } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { normalizeDisabledTuiAgents } from '../../../shared/agent-launch/catalog/tui-agent-selection'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

type HookReportSettings =
  | (Partial<Pick<GlobalSettings, 'agentStatusHooksEnabled' | 'disabledTuiAgents'>> &
      AgentHookConsentGlobalSettings)
  | null

export const AGENT_HOOK_NOT_CONSENTED_DETAIL = 'Agent hook installation has not been approved.'

const lastInstallOutcomes = new Map<AgentHookTarget, AgentHookInstallStatus>()

export function recordManagedAgentHookOutcomes(statuses: readonly AgentHookInstallStatus[]): void {
  for (const status of statuses) {
    lastInstallOutcomes.set(status.agent, status)
  }
}

export function clearManagedAgentHookOutcomes(agents?: readonly AgentHookTarget[]): void {
  if (!agents) {
    lastInstallOutcomes.clear()
    return
  }
  for (const agent of agents) {
    lastInstallOutcomes.delete(agent)
  }
}

/** Merge live disk hook status with settings and startup skip outcomes so `skipped` stays observable. */
export function mergeManagedAgentHookReport(
  live: readonly AgentHookInstallStatus[],
  settings: HookReportSettings = null,
  consentActive?: boolean
): AgentHookInstallStatus[] {
  const hooksEnabled = isAgentHookConsentProfile(settings, consentActive)
    ? isLocalAgentStatusHooksEnabled(settings, consentActive) ||
      readAgentHookPrompt(settings) !== 'never'
    : isAgentStatusHooksEnabled(settings)
  const disabled = new Set(normalizeDisabledTuiAgents(settings?.disabledTuiAgents))
  return live.map((status) => {
    if (status.state !== 'not_installed' || status.managedHooksPresent) {
      return status
    }
    if (!hooksEnabled) {
      return {
        ...status,
        state: 'skipped',
        skipReason: 'hooks_disabled',
        detail: 'Agent status hooks are disabled in Settings.'
      }
    }
    if (disabled.has(status.agent)) {
      return {
        ...status,
        state: 'skipped',
        skipReason: 'agent_disabled',
        detail: 'Agent is disabled in Settings.'
      }
    }
    if (!isAgentHookInstallAllowed(settings, status.agent, consentActive)) {
      return {
        ...status,
        state: 'skipped',
        skipReason: 'not_consented',
        detail: AGENT_HOOK_NOT_CONSENTED_DETAIL
      }
    }
    const recorded = lastInstallOutcomes.get(status.agent)
    if (
      recorded?.state === 'skipped' &&
      (recorded.skipReason === 'cli_not_found' || recorded.skipReason === 'cli_presence_unknown')
    ) {
      return {
        ...status,
        state: 'skipped',
        skipReason: recorded.skipReason,
        detail: recorded.detail
      }
    }
    return status
  })
}
