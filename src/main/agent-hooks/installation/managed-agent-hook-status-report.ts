import { EventEmitter } from 'node:events'
import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  isAgentStatusHooksEnabled,
  isAgentStatusHooksEnabledForAgent
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { fileErrorPath } from '../../filesystem/file-write-error'
import { normalizeDisabledTuiAgents } from '../../../shared/agent-launch/catalog/tui-agent-selection'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { errorMessage } from '../../../shared/errors/error-message'

type HookReportSettings = Partial<
  Pick<GlobalSettings, 'agentStatusHooksEnabled' | 'disabledTuiAgents' | 'agentHookAdmission'>
> | null

/** Emits a data-free 'changed' once any managed hook write settles; listeners re-read the disk. */
export const managedAgentHookEvents = new EventEmitter()

const lastInstallOutcomes = new Map<AgentHookInstallStatus['agent'], AgentHookInstallStatus>()

export const lastHookOutcome = (agent: AgentHookInstallStatus['agent']) =>
  lastInstallOutcomes.get(agent)

export function recordManagedAgentHookOutcomes(statuses: readonly AgentHookInstallStatus[]): void {
  for (const status of statuses) {
    lastInstallOutcomes.set(status.agent, status)
  }
}

export function clearManagedAgentHookOutcomes(
  agents?: readonly AgentHookInstallStatus['agent'][]
): void {
  if (!agents) {
    lastInstallOutcomes.clear()
    return
  }
  for (const agent of agents) {
    lastInstallOutcomes.delete(agent)
  }
}

/** Merge live disk hook status with settings and launch skip outcomes so `skipped` stays observable. */
export function mergeManagedAgentHookReport(
  live: readonly AgentHookInstallStatus[],
  settings: HookReportSettings = null
): AgentHookInstallStatus[] {
  const admitted = settings?.agentHookAdmission?.version === 3
  const disabled = new Set(normalizeDisabledTuiAgents(settings?.disabledTuiAgents))
  return live.map((status) => {
    if (status.state !== 'not_installed') {
      return status
    }
    const agentDisabled = disabled.has(status.agent)
    const hooksDisabled = admitted
      ? !agentDisabled && !isAgentStatusHooksEnabledForAgent(settings, status.agent)
      : !isAgentStatusHooksEnabled(settings)
    if (hooksDisabled) {
      return {
        ...status,
        failureKind: undefined,
        state: 'skipped',
        skipReason: 'hooks_disabled',
        detail: 'Agent status hooks are disabled in Settings.'
      }
    }
    if (agentDisabled) {
      return {
        ...status,
        failureKind: undefined,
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
        failureKind: undefined,
        state: 'skipped',
        skipReason: recorded.skipReason,
        detail: recorded.detail
      }
    }
    return status
  })
}

export function errorStatus(
  agent: AgentHookInstallStatus['agent'],
  error: unknown
): AgentHookInstallStatus {
  const source = typeof error === 'object' && error !== null ? error : {}
  const code = 'code' in source ? source.code : undefined
  return {
    agent,
    state: 'error',
    configPath: fileErrorPath(error),
    ...(typeof code === 'string' ? { errorCode: code } : {}),
    managedHooksPresent: false,
    detail: errorMessage(error)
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
