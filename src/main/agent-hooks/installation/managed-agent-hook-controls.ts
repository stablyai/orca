import {
  claudeLaunchVersions,
  clearPendingHookInstalls,
  reuseTerminalHookInstall
} from './managed-hook-launch-cache'
import {
  AGENT_HOOK_WRITE_TARGETS,
  isNoticeOnlyAdmission,
  readAgentHookAdmission,
  type AgentHookWriteTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { getManagedAgentHookTarget } from '../../../shared/agent-hook-listener/configuration/managed-agent-hook-targets'
import { normalizeDisabledTuiAgents } from '../../../shared/agent-launch/catalog/tui-agent-selection'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { AgentLaunchProfileSettings } from '../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import {
  type AgentStatusHooksSettings,
  isAgentStatusHooksEnabledForAgent
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { errorMessage } from '../../../shared/errors/error-message'
import { probeClaudeHookInstall } from '../../claude/hooks/windows-hook-files'
import { recordHookRemoval } from './agent-hook-launch-state'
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

type TargetOptions = {
  agents?: readonly AgentHookWriteTarget[]
  shouldContinue?: (agent: AgentHookWriteTarget) => boolean
}

type InstallOptions = {
  agents: readonly AgentHookTarget[]
  hermesProfile?: string | null
  shouldHydrateShellPath?: boolean
  onInstallError?: (agent: AgentHookTarget, error: unknown) => void
  shouldContinue?: (agent: AgentHookWriteTarget) => boolean
  probeHelper?: boolean
  claudeProfile?: {
    routedHome(availability: 'identity'): string | null
    prepareTerminalHooks(): Promise<boolean>
  }
}

type ApplyOptions = TargetOptions & {
  /** Off means skip, never remove: another Orca's panes run on these same user-global entries. */
  keepSharedEntries?: boolean | (() => Promise<boolean>)
}

type RemoveOptions = Pick<TargetOptions, 'agents'> & {
  /** Removes the copies installs made where these launch settings run an agent, too. */
  launchSettings?: NonNullable<ManagedHookSettings>
}

let managedWork = Promise.resolve()
let claudeWork = Promise.resolve()

// Startup and master settings touch both queues. Neither should hold the other open.
function hookWorkGroups(
  agents: readonly AgentHookWriteTarget[] = AGENT_HOOK_WRITE_TARGETS
): AgentHookWriteTarget[][] {
  return [
    agents.filter((agent) => agent === 'claude'),
    agents.filter((agent) => agent !== 'claude')
  ].filter((group) => group.length > 0)
}

// Claude can wait on its account worker. Only work touching Claude must drain those writes.
export function serializeManagedAgentHookWork<T>(
  run: () => Promise<T>,
  agents?: readonly AgentHookWriteTarget[],
  changed?: () => boolean
): Promise<T> {
  // A later launch must queue behind an intervening settings edit or removal.
  if (!changed) {
    clearPendingHookInstalls()
  }
  const claude = !agents?.length || agents.includes('claude')
  const others = !agents?.length || agents.some((agent) => agent !== 'claude')
  const result = Promise.all([claude && claudeWork, others && managedWork]).then(run)
  const settled = Promise.allSettled([result]).then(() => undefined)
  if (claude) {
    claudeWork = settled
  }
  if (others) {
    managedWork = settled
  }
  void settled.then(() => {
    if (!changed || changed()) {
      managedAgentHookEvents.emit('changed')
    }
  })
  return result
}

type RefreshOptions = TargetOptions & ManagedAgentHookScriptRefreshOptions

// Refresh owned scripts before CLI presence gating; user-wide configs may still invoke them.
export async function refreshManagedAgentHookScripts(
  options: RefreshOptions = {},
  settings: ManagedHookSettings = null
): Promise<void> {
  await Promise.all(
    hookWorkGroups(options.agents).map((agents) =>
      serializeManagedAgentHookWork(() => refreshScripts({ ...options, agents }, settings), agents)
    )
  )
}

function eligibleForRefresh(
  settings: ManagedHookSettings,
  options: RefreshOptions,
  agent: AgentHookWriteTarget
): boolean {
  const admission = readAgentHookAdmission(settings)
  return (
    (!admission ||
      isNoticeOnlyAdmission(admission) ||
      isAgentStatusHooksEnabledForAgent(settings, agent)) &&
    (options.shouldContinue?.(agent) ?? true)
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
      !eligibleForRefresh(settings, options, agent)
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
  settings: ManagedHookSettings,
  options: InstallOptions
): Promise<AgentHookInstallStatus[]> {
  const [agent] = options.agents
  if (!agent) {
    return Promise.resolve([])
  }
  if (options.agents.length !== 1 || !settings) {
    return serializeManagedAgentHookWork(() => installHooks(settings, options), options.agents)
  }
  return reuseTerminalHookInstall({
    agent,
    settings,
    hermesProfile: options.hermesProfile,
    shouldContinue: () =>
      isAgentStatusHooksEnabledForAgent(settings, agent) &&
      options.shouldContinue?.(agent) !== false,
    enqueue: (run, changed) => serializeManagedAgentHookWork(run, options.agents, changed),
    claudeHome: () => options.claudeProfile?.routedHome('identity'),
    install: async () => {
      const results = await installHooks(settings, options)
      const profileReady =
        agent !== 'claude' ||
        !results[0] ||
        results[0].state === 'skipped' ||
        options.shouldContinue?.(agent) === false ||
        (await options.claudeProfile?.prepareTerminalHooks()) !== false
      return { results, profileReady }
    }
  })
}

async function installHooks(
  settings: ManagedHookSettings,
  options: InstallOptions
): Promise<AgentHookInstallStatus[]> {
  const disabled = new Set(normalizeDisabledTuiAgents(settings?.disabledTuiAgents))
  const installers = selectedInstallers(options.agents).filter(
    ([agent]) =>
      disabled.has(agent) ||
      (isAgentStatusHooksEnabledForAgent(settings, agent) &&
        options.shouldContinue?.(agent) !== false)
  )
  const targets = installers.flatMap(([agent]) =>
    disabled.has(agent) ? [] : (getManagedAgentHookTarget(agent) ?? [])
  )
  let presenceByAgent
  try {
    presenceByAgent = !targets.length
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
  const results: AgentHookInstallStatus[] = []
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
    if (presence?.state !== 'found') {
      results.push(
        skippedStatus(
          agent,
          presence?.state === 'unknown' ? 'cli_presence_unknown' : 'cli_not_found',
          'CLI not found; managed hook install skipped.'
        )
      )
      continue
    }
    const claude =
      agent === 'claude' ? await probeClaudeHookInstall(presence.executablePath, options) : null
    if (agent === 'claude' && shouldContinue && !shouldContinue(agent)) {
      continue
    }
    const status = await runInstaller(entry, options.onInstallError, {
      hermesProfile: options.hermesProfile,
      ...(claude?.version ? { cliVersion: claude.version } : {}),
      ...(shouldContinue ? { shouldContinue: () => shouldContinue(agent) } : {}),
      ...(settings ? { launchSettings: settings } : {})
    })
    if (claude && status.state === 'installed') {
      claudeLaunchVersions.set(status, claude)
    }
    results.push(status)
  }
  recordManagedAgentHookOutcomes(results)
  return results
}

async function enqueueRemoval(
  { agents, keepSharedEntries }: Pick<ApplyOptions, 'agents' | 'keepSharedEntries'>,
  run: (
    group: readonly AgentHookWriteTarget[],
    shared: boolean
  ) => Promise<AgentHookInstallStatus[]>,
  scope: 'native' | 'all' = agents ? 'native' : 'all'
): Promise<AgentHookInstallStatus[]> {
  let shared: Promise<boolean> | undefined
  const keep = () =>
    typeof keepSharedEntries === 'function' ? (shared ??= keepSharedEntries()) : !!keepSharedEntries
  const removals = hookWorkGroups(agents).map((group) => {
    const result = serializeManagedAgentHookWork(async () => run(group, await keep()), group)
    recordHookRemoval(group, group.includes('claude') ? claudeWork : managedWork, scope)
    return result
  })
  return (await Promise.all(removals)).flat()
}

export function removeManagedAgentHooks(
  options: RemoveOptions & { keepSharedEntries?: () => Promise<boolean> } = {}
): Promise<AgentHookInstallStatus[]> {
  return enqueueRemoval(options, async (agents, shared) =>
    shared ? [] : removeHooks({ ...options, agents })
  )
}

async function removeHooks(options: RemoveOptions): Promise<AgentHookInstallStatus[]> {
  clearManagedAgentHookOutcomes(options.agents)
  const allowed = options.agents ? new Set(options.agents) : null
  const results: AgentHookInstallStatus[] = []
  const { launchSettings } = options
  for (const [agent, remove] of MANAGED_AGENT_HOOK_REMOVERS) {
    if (allowed !== null && !allowed.has(agent)) {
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
  agents?: readonly string[],
  settings?: NonNullable<ManagedHookSettings>
): Promise<AgentHookInstallStatus[]> {
  const readers = agents
    ? MANAGED_AGENT_HOOK_STATUS_READERS.filter(([agent]) => agents.includes(agent))
    : MANAGED_AGENT_HOOK_STATUS_READERS
  return await Promise.all(
    readers.map(async ([agent, getStatus]) => {
      try {
        return await getStatus(settings)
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
  const admission = settings?.agentHookAdmission
  const waiting = admission?.version === 3 && admission.phase === 'waiting'
  const automaticOff = admission?.version === 3 && admission.autoOff
  const launchSettings = settings ?? undefined
  if (!enabled && !waiting && !automaticOff) {
    return enqueueRemoval(options, async (agents, shared) =>
      shared
        ? getManagedAgentHookStatuses(agents, launchSettings)
        : removeHooks({ agents, launchSettings })
    )
  }
  const unavailable = normalizeDisabledTuiAgents(settings?.disabledTuiAgents)
  const disabled = AGENT_HOOK_WRITE_TARGETS.filter(
    (agent) => unavailable.includes(agent) && (!options.agents || options.agents.includes(agent))
  )
  // Settings only grant permission for the next terminal. Removals take effect immediately.
  return enqueueRemoval(
    { ...options, agents: disabled },
    async (group, shared) => {
      const agents = group.filter((agent) => !options.shouldContinue?.(agent))
      if (agents.length === 0 || shared) {
        return []
      }
      return removeHooks({ agents, launchSettings })
    },
    'all'
  )
}
