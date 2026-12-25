import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { AsyncLocalStorage } from 'node:async_hooks'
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
import { reportAgentHookFailure } from './agent-hook-failure-sink'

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

const lastRemovals = new Map<AgentHookInstallStatus['agent'], AgentHookInstallStatus>()

export function recordAgentHookRemovals(
  statuses: AgentHookInstallStatus[]
): AgentHookInstallStatus[] {
  statuses.forEach((status) => lastRemovals.set(status.agent, status))
  return statuses
}

/** Whether the last removal failed and this read fails too; a read that works forgets that removal. */
export function removalStillFailed(live: AgentHookInstallStatus): boolean {
  if (live.state !== 'error') {
    lastRemovals.delete(live.agent)
  }
  return lastRemovals.get(live.agent)?.state === 'error'
}

/** Merge live disk hook status with settings and startup skip outcomes so `skipped` stays observable. */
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

export const pluginAgents = ['opencode', 'opencode2', 'pi', 'omp'] as const
type Agent = (typeof pluginAgents)[number]
type Write = (report: (error: unknown) => void) => void | 'missing'
type PluginFile = { path: string; write: Write }
export type PluginFiles = Partial<Record<Agent, PluginFile>> & {
  omp?: PluginFile & { fallback?: PluginFile }
  probing?: Promise<ReadonlySet<TuiAgent>>
}
export const waitingPlugins = new Map<string, PluginFiles>()
// A preflight may be cancelled or lose its id to another spawn.
export type PluginPreparation = { files: PluginFiles; publish?: (id: string) => void }
export const preparingPlugins = new AsyncLocalStorage<PluginPreparation>()

export function rememberPlugin(id: string, agent: Agent, path: string, write: Write) {
  const pending = preparingPlugins.getStore()
  const files = pending?.files ?? waitingPlugins.get(id) ?? {}
  files[agent] = { path, write }
  if (!pending) {
    waitingPlugins.set(id, files)
  }
}

export function installPluginAgents(agents: readonly Agent[], allowed?: (agent: Agent) => boolean) {
  const results: AgentHookInstallStatus[] = []
  for (const agent of agents) {
    const installed = new Map<string, boolean>()
    let failure: AgentHookInstallStatus | undefined
    let missing = false
    for (const [id, files] of waitingPlugins) {
      const target = files[agent]
      if (!target || (files.probing && agent !== 'omp') || allowed?.(agent) === false) {
        continue
      }
      const fallback = agent === 'omp' ? files.omp?.fallback : undefined
      for (const { path, write } of fallback ? [fallback, target] : [target]) {
        if (installed.has(path)) {
          continue
        }
        installed.set(path, true)
        const report = (error: unknown) => {
          installed.set(path, false)
          failure ??= { ...errorStatus(agent, error), failureKind: 'write' }
        }
        try {
          if (write(report) === 'missing') {
            missing = true
            installed.set(path, false)
          }
        } catch (error) {
          report(error)
        }
      }
      if (installed.get(target.path) && (!fallback || installed.get(fallback.path))) {
        delete files[agent]
        if (!Object.keys(files).length) {
          waitingPlugins.delete(id)
        }
      }
    }
    const success = { agent, managedHooksPresent: true, configPath: '', detail: null }
    if (failure && allowed?.(agent) !== false) {
      reportAgentHookFailure('setup', agent, failure)
    }
    if (failure || (installed.size && !missing)) {
      results.push(failure ?? { ...success, state: 'installed' })
    }
  }
  return results
}
