import {
  normalizeAgentHookRemovalPending,
  readAgentHookAdmissionPhase,
  type AgentHookWriteTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import {
  AGENT_HOOK_TARGETS,
  isAgentHookTarget,
  type AgentHookInstallStatus,
  type AgentHookTarget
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
  clearedAgentHookRemovalTargets,
  isAgentStatusHooksEnabledForAgent,
  nextAgentHookRemovalPending
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { errorMessage } from '../../../shared/errors/error-message'
import { probeClaudeHookInstall } from '../../claude/hooks/windows-hook-files'
import { detectLocalManagedAgentCliPresence } from './local-agent-cli-presence'
import {
  MANAGED_AGENT_HOOK_ASYNC_REMOVERS,
  selectedInstallers,
  runInstaller,
  MANAGED_AGENT_HOOK_REMOVERS,
  MANAGED_AGENT_HOOK_SCRIPT_REFRESHERS,
  MANAGED_AGENT_HOOK_STATUS_READERS,
  type ManagedAgentHookScriptRefreshOptions
} from './managed-agent-hook-registry'
import { observeRemoveStatus, reportAgentHookFailure } from './agent-hook-failure-sink'
import {
  pluginAgents,
  installPluginAgents,
  clearManagedAgentHookOutcomes,
  errorStatus,
  managedAgentHookEvents,
  skippedStatus,
  recordManagedAgentHookOutcomes
} from './managed-agent-hook-status-report'

type ManagedHookSettings =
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
  probeHelper?: boolean
}

type ApplyOptions = InstallOptions & {
  cleanupOnly?: boolean
  /** Off means skip, never remove: another Orca's panes run on these same user-global entries. */
  keepSharedEntries?: boolean | (() => Promise<boolean>)
  shouldContinueRemoval?: (agent: AgentHookTarget) => boolean
  onRemoved?: (cleared: readonly AgentHookTarget[]) => void | Promise<void>
}

type RemoveOptions = Pick<InstallOptions, 'agents'> & {
  /** Removes the copies installs made where these launch settings run an agent, too. */
  launchSettings?: NonNullable<ManagedHookSettings>
  shouldContinue?: (agent: AgentHookTarget) => boolean
  onRemoved?: (cleared: readonly AgentHookTarget[]) => void | Promise<void>
}

export type PendingRemovalStore = {
  getSettings: () => Pick<GlobalSettings, 'agentHookRemovalPending'>
  isWritesFrozen?: () => boolean
  updateSettings?: (
    updates: Pick<GlobalSettings, 'agentHookRemovalPending'>,
    options?: { notifyListeners?: boolean }
  ) => unknown
  updateSettingsAndFlush?: (
    updates: Partial<Pick<GlobalSettings, 'agentHookRemovalPending'>>,
    options?: {
      notifyListeners?: boolean
      shouldUpdate?: (current: Pick<GlobalSettings, 'agentHookRemovalPending'>) => boolean
      deriveUpdates?: (
        current: Pick<GlobalSettings, 'agentHookRemovalPending'>
      ) => Pick<GlobalSettings, 'agentHookRemovalPending'>
    }
  ) => Promise<unknown>
}

export async function clearAgentHookRemovalPending(
  store: PendingRemovalStore,
  cleared: readonly AgentHookTarget[]
): Promise<void> {
  if (cleared.length === 0 || store.isWritesFrozen?.()) {
    return
  }
  const current = normalizeAgentHookRemovalPending(store.getSettings().agentHookRemovalPending)
  if (!current || !cleared.some((agent) => current.includes(agent))) {
    return
  }
  const derive = (settings: Pick<GlobalSettings, 'agentHookRemovalPending'>) => ({
    agentHookRemovalPending: nextAgentHookRemovalPending(
      settings.agentHookRemovalPending,
      [],
      cleared
    )
  })
  try {
    if (store.updateSettingsAndFlush) {
      await store.updateSettingsAndFlush(
        {},
        {
          notifyListeners: false,
          shouldUpdate: (latest) => {
            const pending = normalizeAgentHookRemovalPending(latest.agentHookRemovalPending)
            return Boolean(pending && cleared.some((agent) => pending.includes(agent)))
          },
          deriveUpdates: derive
        }
      )
    } else {
      store.updateSettings?.(derive(store.getSettings()), { notifyListeners: false })
    }
  } catch (error) {
    console.warn('[agent-hooks] failed to clear pending hook removals:', error)
  }
}

let managedWork = Promise.resolve()
let activeManagedWork = 0

// Queue only the outer command. Cleanup must drain earlier writes even if one failed.
export function serializeManagedAgentHookWork<T>(
  settings: ManagedHookSettings,
  run: () => Promise<T>,
  force = false
): Promise<T> {
  if (
    !force &&
    activeManagedWork === 0 &&
    readAgentHookAdmissionPhase(settings) === null &&
    !normalizeAgentHookRemovalPending(settings?.agentHookRemovalPending)
  ) {
    return run()
  }
  activeManagedWork += 1
  const result = managedWork.then(run)
  managedWork = Promise.allSettled([result]).then(() => {
    activeManagedWork -= 1
  })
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
      ? pluginAgents.filter(
          (agent) =>
            (!options.agents || options.agents.includes(agent)) &&
            isAgentStatusHooksEnabledForAgent(settings, agent)
        )
      : []
  let presenceByAgent
  try {
    presenceByAgent =
      admitted && !targets.length
        ? {}
        : await detectLocalManagedAgentCliPresence(targets, settings, {
            shouldHydrateShellPath: options.shouldHydrateShellPath
          })
  } catch (error) {
    if (targets.some((t) => options.shouldContinue?.(t.agent) !== false)) {
      reportAgentHookFailure('setup', 'none', error)
    }
    const detail = errorMessage(error)
    const skipped = installers.map(([agent]) =>
      disabled.has(agent)
        ? skippedStatus(agent, 'agent_disabled', 'Agent is disabled in Settings.')
        : skippedStatus(agent, 'cli_presence_unknown', detail)
    )
    recordManagedAgentHookOutcomes(skipped)
    return skipped
  }

  const { shouldContinue } = options
  const results = installPluginAgents(plugins, shouldContinue)
  for (const entry of installers) {
    const [agent] = entry
    if (disabled.has(agent)) {
      results.push(skippedStatus(agent, 'agent_disabled', 'Agent is disabled in Settings.'))
      continue
    }
    if (shouldContinue && !shouldContinue(agent)) {
      const msg = 'Agent status hooks were disabled before install completed.'
      results.push(skippedStatus(agent, 'hooks_disabled', msg))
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
      agent === 'claude' ? await probeClaudeHookInstall(presence?.executablePath, options) : null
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
  return serializeManagedAgentHookWork(options.launchSettings ?? null, async () => {
    if (options.keepSharedEntries && (await options.keepSharedEntries())) {
      const skipped = (options.agents ?? AGENT_HOOK_TARGETS).filter(isAgentHookTarget)
      await options.onRemoved?.(skipped)
      return []
    }
    const statuses = await removeHooks(options)
    const cleared = clearedAgentHookRemovalTargets(statuses)
    if (cleared.length > 0) {
      await options.onRemoved?.(cleared)
    }
    return statuses
  })
}

export function removePendingManagedAgentHooks(options: {
  getSettings: () => ManagedHookSettings
  isQuitting?: () => boolean
  keepSharedEntries?: () => Promise<boolean>
  onRemoved?: (cleared: readonly AgentHookTarget[]) => void | Promise<void>
}): Promise<AgentHookInstallStatus[]> {
  return serializeManagedAgentHookWork(
    options.getSettings(),
    async () => {
      if (options.isQuitting?.()) {
        return []
      }
      const current = options.getSettings()
      const pending = normalizeAgentHookRemovalPending(current?.agentHookRemovalPending)
      if (!pending) {
        return []
      }
      const turnedOn = pending.filter((agent) => isAgentStatusHooksEnabledForAgent(current, agent))
      const toRemove = pending.filter((agent) => !isAgentStatusHooksEnabledForAgent(current, agent))
      if (toRemove.length === 0) {
        await options.onRemoved?.(turnedOn)
        return []
      }
      if (options.keepSharedEntries && (await options.keepSharedEntries())) {
        await options.onRemoved?.(pending)
        return []
      }
      const statuses = await removeHooks({
        agents: toRemove,
        launchSettings: current ?? undefined,
        shouldContinue: (agent) =>
          !options.isQuitting?.() &&
          !isAgentStatusHooksEnabledForAgent(options.getSettings(), agent)
      })
      const cleared = [...turnedOn, ...clearedAgentHookRemovalTargets(statuses)]
      if (cleared.length > 0) {
        await options.onRemoved?.(cleared)
      }
      return statuses
    },
    true
  )
}

async function removeHooks(options: RemoveOptions): Promise<AgentHookInstallStatus[]> {
  clearManagedAgentHookOutcomes(options.agents)
  const allowed = options.agents ? new Set(options.agents) : null
  const results: AgentHookInstallStatus[] = []
  const { launchSettings, shouldContinue } = options
  for (const [agent, remove] of MANAGED_AGENT_HOOK_REMOVERS) {
    if (allowed !== null && !allowed.has(agent)) {
      continue
    }
    if (shouldContinue && !shouldContinue(agent)) {
      continue
    }
    try {
      results.push(observeRemoveStatus(agent, await remove({ launchSettings }), false))
    } catch (error) {
      results.push(observeRemoveStatus(agent, errorStatus(agent, error), false))
    }
  }
  return results
}

export async function removeManagedAgentHooksAsync(
  options: RemoveOptions = {}
): Promise<AgentHookInstallStatus[]> {
  const allowed = options.agents ? new Set(options.agents) : null
  return await Promise.all(
    MANAGED_AGENT_HOOK_ASYNC_REMOVERS.filter(
      ([agent]) => allowed === null || allowed.has(agent)
    ).map(async ([agent, remove]) => {
      try {
        return observeRemoveStatus(agent, await remove())
      } catch (error) {
        return observeRemoveStatus(agent, errorStatus(agent, error))
      }
    })
  )
}

export async function getManagedAgentHookStatuses(
  agents?: readonly string[]
): Promise<AgentHookInstallStatus[]> {
  const readers = agents
    ? MANAGED_AGENT_HOOK_STATUS_READERS.filter(([agent]) => agents.includes(agent))
    : MANAGED_AGENT_HOOK_STATUS_READERS
  return await Promise.all(
    readers.map(async ([agent, getStatus]) => {
      try {
        return await getStatus()
      } catch (error) {
        return errorStatus(agent, error)
      }
    })
  )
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
    if (await keepSharedEntries()) {
      const skipped = (options.agents ?? AGENT_HOOK_TARGETS).filter(isAgentHookTarget)
      await options.onRemoved?.(skipped)
      return await getManagedAgentHookStatuses()
    }
    const statuses = await removeHooks({
      agents: options.agents,
      launchSettings,
      shouldContinue: options.shouldContinueRemoval
    })
    const cleared = clearedAgentHookRemovalTargets(statuses)
    if (cleared.length > 0) {
      await options.onRemoved?.(cleared)
    }
    return statuses
  }
  const disabled = normalizeDisabledTuiAgents(settings?.disabledTuiAgents)
    .filter(isManagedAgentHookTarget)
    .filter((agent) => !options.agents || options.agents.includes(agent))
  const installed = options.cleanupOnly || waiting ? [] : await installHooks(settings, options)
  const disabledToRemove = options.shouldContinue
    ? disabled.filter((agent) => !options.shouldContinue?.(agent))
    : disabled
  if (disabledToRemove.length === 0) {
    return installed
  }
  if (await keepSharedEntries()) {
    await options.onRemoved?.(disabledToRemove)
    return installed
  }
  const statuses = await removeHooks({
    agents: disabledToRemove,
    launchSettings,
    shouldContinue: options.shouldContinueRemoval
  })
  const cleared = clearedAgentHookRemovalTargets(statuses)
  if (cleared.length > 0) {
    await options.onRemoved?.(cleared)
  }
  const removed = new Map(statuses.map((status) => [status.agent, status]))
  return installed.map((status) => removed.get(status.agent) ?? status)
}
