import {
  readAgentHookAdmissionPhase,
  type AgentHookWriteTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  getManagedAgentHookTarget,
  isManagedAgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/managed-agent-hook-targets'
import { normalizeDisabledTuiAgents } from '../../../shared/agent-launch/catalog/tui-agent-selection'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { AgentLaunchProfileSettings } from '../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import {
  type AgentStatusHooksSettings,
  isAgentStatusHooksEnabledForAgent
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { probeClaudeCliVersion } from '../../claude/cli-capabilities/claude-hook-event-versions'
import {
  BARE_SHELL_PLUGIN_AGENTS,
  detectLocalManagedAgentCliPresence,
  cliPresenceTarget
} from './local-agent-cli-presence'
import {
  MANAGED_AGENT_HOOK_ASYNC_REMOVERS,
  MANAGED_AGENT_HOOK_STATUS_READERS,
  type ManagedAgentHookStatusReader as Reader,
  selectedInstallers,
  runInstaller,
  MANAGED_AGENT_HOOK_REMOVERS,
  MANAGED_AGENT_HOOK_SCRIPT_REFRESHERS,
  type ManagedAgentHookScriptRefreshOptions
} from './managed-agent-hook-registry'
import {
  clearManagedAgentHookOutcomes,
  errorStatus,
  managedAgentHookEvents,
  skippedStatus,
  recordManagedAgentHookOutcomes
} from './managed-agent-hook-status-report'

export type ManagedHookSettings =
  | (AgentStatusHooksSettings &
      AgentLaunchProfileSettings &
      Partial<Pick<GlobalSettings, 'agentCmdOverrides'>>)
  | null

type InstallOptions = {
  /** Set only for an explicit user action, never for startup reconciliation. */
  userInitiated?: boolean
  shouldHydrateShellPath?: boolean
  onInstallError?: (agent: AgentHookTarget, error: unknown) => void
  birthProof?: boolean
  shouldContinue?: (agent: AgentHookWriteTarget) => boolean
  agents?: readonly AgentHookWriteTarget[]
  skipCliCheck?: boolean
}

type ApplyOptions = InstallOptions & {
  cleanupOnly?: boolean
  /** Off means skip, never remove: another Orca's panes run on these same user-global entries. */
  keepSharedEntries?: boolean | (() => Promise<boolean>)
}

type RemoveOptions = Pick<InstallOptions, 'agents'> & {
  /** Removes the copies installs made where these launch settings run an agent, too. */
  launchSettings?: NonNullable<ManagedHookSettings>
}

let managedWork = Promise.resolve()

// Queue only the outer command. Cleanup must drain earlier writes even if one failed.
export function serializeManagedAgentHookWork<T>(
  settings: ManagedHookSettings,
  run: () => Promise<T>
): Promise<T> {
  if (readAgentHookAdmissionPhase(settings) === null) {
    return run()
  }
  const result = managedWork.then(run)
  managedWork = Promise.allSettled([result]).then(() => undefined)
  void managedWork.then(() => managedAgentHookEvents.emit('changed'))
  return result
}

type RefreshOptions = Pick<InstallOptions, 'agents' | 'shouldContinue'> &
  ManagedAgentHookScriptRefreshOptions

// Refresh owned scripts before CLI presence gating; user-wide configs may still invoke them.
export function refreshManagedAgentHookScripts(
  options: RefreshOptions = {},
  settings: ManagedHookSettings = null
): Promise<void> {
  return serializeManagedAgentHookWork(settings, () => refreshScripts(options, settings))
}

function eligibleForInstall(
  settings: ManagedHookSettings,
  options: RefreshOptions,
  agent: AgentHookWriteTarget
): boolean {
  return (
    readAgentHookAdmissionPhase(settings) === null ||
    (isAgentStatusHooksEnabledForAgent(settings, agent) &&
      (options.shouldContinue?.(agent) ?? true))
  )
}

async function refreshScripts(
  options: RefreshOptions,
  settings: ManagedHookSettings
): Promise<void> {
  const allowed = options.agents ? new Set(options.agents) : null
  for (const [agent, refresh] of MANAGED_AGENT_HOOK_SCRIPT_REFRESHERS) {
    if (
      (allowed !== null && !allowed.has(agent)) ||
      !eligibleForInstall(settings, options, agent)
    ) {
      continue
    }
    try {
      await refresh(options)
    } catch (error) {
      console.error(`[agent-hooks] Failed to refresh ${agent} managed script:`, error)
    }
  }
}

export function installManagedAgentHooks(
  settings: ManagedHookSettings = null,
  options: InstallOptions = {}
): Promise<AgentHookInstallStatus[]> {
  return serializeManagedAgentHookWork(settings, () => installHooks(settings, options))
}

async function installHooks(
  settings: ManagedHookSettings,
  options: InstallOptions
): Promise<AgentHookInstallStatus[]> {
  await refreshScripts(options, settings)
  const disabled = new Set(normalizeDisabledTuiAgents(settings?.disabledTuiAgents))
  const admitted = readAgentHookAdmissionPhase(settings) !== null
  const requested = selectedInstallers({ agents: options.agents?.filter(isManagedAgentHookTarget) })
  const installers = admitted
    ? requested.filter(
        ([agent]) => disabled.has(agent) || eligibleForInstall(settings, options, agent)
      )
    : requested
  const targets = installers.flatMap(([agent]) =>
    disabled.has(agent) ? [] : (getManagedAgentHookTarget(agent) ?? [])
  )
  const plugins =
    admitted || options.birthProof
      ? BARE_SHELL_PLUGIN_AGENTS.filter(
          (agent) =>
            (!options.agents || options.agents.includes(agent)) &&
            isAgentStatusHooksEnabledForAgent(settings, agent) &&
            options.shouldContinue?.(agent) !== false
        )
      : []
  const piCli = plugins.flatMap((a) => (a === 'pi' || a === 'omp' ? cliPresenceTarget(a) : []))
  let presenceByAgent
  try {
    presenceByAgent =
      admitted && !targets.length && !piCli.length
        ? {}
        : await detectLocalManagedAgentCliPresence<AgentHookWriteTarget>(
            [...targets, ...piCli],
            settings,
            { shouldHydrateShellPath: options.shouldHydrateShellPath }
          )
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    const skipped = installers.map(([agent]) =>
      disabled.has(agent)
        ? skippedStatus(agent, 'agent_disabled', 'Agent is disabled in Settings.')
        : skippedStatus(agent, 'cli_presence_unknown', detail)
    )
    recordManagedAgentHookOutcomes(skipped)
    return skipped
  }

  const { shouldContinue } = options
  const results: AgentHookInstallStatus[] = []
  if (plugins.length) {
    const { installPluginAgents } = await import('./plugin-agent-files.js')
    const found = (agent: AgentHookWriteTarget) =>
      options.skipCliCheck || presenceByAgent[agent]?.state === 'found'
    const agents = plugins.filter((agent) => agent !== 'pi' || found(agent))
    results.push(...(await installPluginAgents(agents, settings, shouldContinue, !found('omp'))))
  }
  for (const entry of installers) {
    const [agent] = entry
    if (disabled.has(agent)) {
      results.push(skippedStatus(agent, 'agent_disabled', 'Agent is disabled in Settings.'))
      continue
    }
    if (shouldContinue && !shouldContinue(agent)) {
      results.push(
        skippedStatus(
          agent,
          'hooks_disabled',
          'Agent status hooks were disabled before install completed.'
        )
      )
      continue
    }
    const presence = presenceByAgent[agent]
    if (presence?.state !== 'found' && !options.skipCliCheck) {
      results.push(
        skippedStatus(
          agent,
          presence?.state === 'unknown' ? 'cli_presence_unknown' : 'cli_not_found',
          'CLI not found; managed hook install skipped.'
        )
      )
      continue
    }
    const cliVersion =
      agent === 'claude' && presence?.executablePath
        ? await probeClaudeCliVersion(presence.executablePath)
        : null
    if (admitted && agent === 'claude' && shouldContinue && !shouldContinue(agent)) {
      continue
    }
    results.push(
      await runInstaller(entry, options.onInstallError, {
        ...(options.userInitiated !== undefined ? { userInitiated: options.userInitiated } : {}),
        ...(cliVersion ? { cliVersion } : {}),
        ...(shouldContinue ? { shouldContinue: () => shouldContinue(agent) } : {}),
        ...(settings ? { launchSettings: settings } : {})
      })
    )
  }
  recordManagedAgentHookOutcomes(results)
  return results
}

export function removeManagedAgentHooks(
  options: RemoveOptions & { keepSharedEntries?: () => Promise<boolean> } = {}
): Promise<AgentHookInstallStatus[]> {
  return serializeManagedAgentHookWork(options.launchSettings ?? null, async () =>
    options.keepSharedEntries && (await options.keepSharedEntries()) ? [] : removeHooks(options)
  )
}

async function removeHooks(options: RemoveOptions): Promise<AgentHookInstallStatus[]> {
  clearManagedAgentHookOutcomes(options.agents)
  const allowed = options.agents ? new Set(options.agents) : null
  const results: AgentHookInstallStatus[] = []
  for (const [agent, remove] of MANAGED_AGENT_HOOK_REMOVERS) {
    if (allowed !== null && !allowed.has(agent)) {
      continue
    }
    try {
      results.push(await remove({ launchSettings: options.launchSettings }))
    } catch (error) {
      results.push(errorStatus(agent, error))
    }
  }
  return results
}

function runForAgents(readers: readonly Reader[], agents?: readonly string[]) {
  return Promise.all(
    readers
      .filter(([agent]) => !agents || agents.includes(agent))
      .map(async ([agent, run]) => {
        try {
          return await run()
        } catch (error) {
          return errorStatus(agent, error)
        }
      })
  )
}

export function removeManagedAgentHooksAsync(options: RemoveOptions = {}) {
  return runForAgents(MANAGED_AGENT_HOOK_ASYNC_REMOVERS, options.agents)
}

export function getManagedAgentHookStatuses(agents?: readonly string[]) {
  return runForAgents(MANAGED_AGENT_HOOK_STATUS_READERS, agents)
}

export function applyAgentStatusHooksEnabled(
  enabled: boolean,
  settings: ManagedHookSettings = null,
  options: ApplyOptions = {}
): Promise<AgentHookInstallStatus[]> {
  return serializeManagedAgentHookWork(settings, () => applyHooks(enabled, settings, options))
}

async function applyHooks(
  enabled: boolean,
  settings: ManagedHookSettings,
  options: ApplyOptions
): Promise<AgentHookInstallStatus[]> {
  const admission = settings?.agentHookAdmission
  const waiting = admission?.version === 3 && admission.phase === 'waiting'
  const automaticOff = admission?.version === 3 && admission.autoOff
  const guard = options.keepSharedEntries
  const keepSharedEntries = () => (typeof guard === 'function' ? guard() : guard)
  const launchSettings = settings ?? undefined
  if (!enabled && !waiting && !automaticOff) {
    return (await keepSharedEntries())
      ? await getManagedAgentHookStatuses()
      : await removeHooks({ agents: options.agents, launchSettings })
  }
  const disabled = normalizeDisabledTuiAgents(settings?.disabledTuiAgents)
    .filter(isManagedAgentHookTarget)
    .filter((agent) => !options.agents || options.agents.includes(agent))
  const installed = options.cleanupOnly || waiting ? [] : await installHooks(settings, options)
  const disabledToRemove = options.shouldContinue
    ? disabled.filter((agent) => !options.shouldContinue?.(agent))
    : disabled
  if (disabledToRemove.length === 0 || (await keepSharedEntries())) {
    return installed
  }
  const statuses = await removeHooks({ agents: disabledToRemove, launchSettings })
  const removed = new Map(statuses.map((status) => [status.agent, status]))
  return installed.map((status) => removed.get(status.agent) ?? status)
}
