import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  isAgentStatusHooksEnabled,
  isAgentStatusHooksEnabledForAgent
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { normalizeDisabledTuiAgents } from '../../../shared/agent-launch/catalog/tui-agent-selection'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

type HookReportSettings = Partial<
  Pick<GlobalSettings, 'agentStatusHooksEnabled' | 'disabledTuiAgents' | 'agentHookAdmission'>
> | null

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
  settings: HookReportSettings = null
): AgentHookInstallStatus[] {
  const hooksEnabled = isAgentStatusHooksEnabled(settings)
  const disabled = new Set(normalizeDisabledTuiAgents(settings?.disabledTuiAgents))
  return live.map((status) => {
    if (status.state !== 'not_installed') {
      return status
    }
    if (
      !hooksEnabled ||
      (settings?.agentHookAdmission?.version === 3 &&
        !disabled.has(status.agent) &&
        !isAgentStatusHooksEnabledForAgent(settings, status.agent))
    ) {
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

export function errorStatus(agent: AgentHookTarget, error: unknown): AgentHookInstallStatus {
  return {
    agent,
    state: 'error',
    configPath: '',
    managedHooksPresent: false,
    detail: error instanceof Error ? error.message : String(error)
  }
}

export function skippedStatus(
  agent: AgentHookTarget,
  skipReason: NonNullable<AgentHookInstallStatus['skipReason']>,
  detail: string
): AgentHookInstallStatus {
  return {
    agent,
    state: 'skipped',
    configPath: '',
    managedHooksPresent: false,
    detail,
    skipReason
  }
}
