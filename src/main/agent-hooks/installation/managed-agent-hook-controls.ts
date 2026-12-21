import {
  isAgentHookWriteAllowed,
  readAgentHookAdmissionPhase,
  type AgentHookWriteSettings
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
  isAgentStatusHooksEnabled,
  isAgentStatusHooksEnabledForAgent
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { probeClaudeCliVersion } from '../../claude/cli-capabilities/claude-hook-event-versions'
import { detectLocalManagedAgentCliPresence } from './local-agent-cli-presence'
import {
  MANAGED_AGENT_HOOK_ASYNC_REMOVERS,
  MANAGED_AGENT_HOOK_INSTALLERS,
  MANAGED_AGENT_HOOK_REMOVERS,
  MANAGED_AGENT_HOOK_SCRIPT_REFRESHERS,
  MANAGED_AGENT_HOOK_STATUS_READERS,
  type ManagedAgentHookInstaller,
  type ManagedAgentHookInstallOptions
} from './managed-agent-hook-registry'
import {
  clearManagedAgentHookOutcomes,
  recordManagedAgentHookOutcomes
} from './managed-agent-hook-status-report'

type ManagedHookSettings =
  | (Partial<Pick<GlobalSettings, 'agentCmdOverrides'>> &
      NonNullable<AgentHookWriteSettings> &
      AgentLaunchProfileSettings)
  | null

type InstallOptions = {
  /** Set only for an explicit user action, never for startup reconciliation. */
  userInitiated?: boolean
  shouldHydrateShellPath?: boolean
  onInstallError?: (agent: AgentHookTarget, error: unknown) => void
  shouldContinue?: (agent: AgentHookTarget) => boolean
  getSettings?: () => ManagedHookSettings
  agents?: readonly AgentHookTarget[]
}

type ApplyOptions = InstallOptions & {
  /** Off means skip, never remove: another Orca's panes run on these same user-global entries. */
  keepSharedEntries?: boolean
}

type RemoveOptions = {
  agents?: readonly AgentHookTarget[]
  /** Removes the copies installs made where these launch settings run an agent, too. */
  launchSettings?: AgentLaunchProfileSettings
}

export type StartupManagedHookAction = 'install' | 'skip'

// Settings are per profile but hooks are user-global; startup removal would break other instances.
export const resolveStartupManagedHookAction = (
  settings: ManagedHookSettings
): StartupManagedHookAction => (isAgentStatusHooksEnabled(settings) ? 'install' : 'skip')

export const shouldContinueManagedHookStartup = (
  isQuitting: boolean,
  settings: ManagedHookSettings,
  agent: AgentHookTarget
): boolean => !isQuitting && isAgentStatusHooksEnabledForAgent(settings, agent)

const errorStatus = (agent: AgentHookTarget, error: unknown): AgentHookInstallStatus => ({
  agent,
  state: 'error',
  configPath: '',
  managedHooksPresent: false,
  detail: error instanceof Error ? error.message : String(error)
})

const skippedStatus = (
  agent: AgentHookTarget,
  skipReason: NonNullable<AgentHookInstallStatus['skipReason']>,
  detail: string
): AgentHookInstallStatus => ({
  agent,
  state: 'skipped',
  configPath: '',
  managedHooksPresent: false,
  detail,
  skipReason
})

const selectedInstallers = (options: InstallOptions): readonly ManagedAgentHookInstaller[] => {
  const allowed = options.agents ? new Set(options.agents) : null
  return allowed
    ? MANAGED_AGENT_HOOK_INSTALLERS.filter(([agent]) => allowed.has(agent))
    : MANAGED_AGENT_HOOK_INSTALLERS
}

async function runInstaller(
  entry: ManagedAgentHookInstaller,
  onInstallError: InstallOptions['onInstallError'],
  options: ManagedAgentHookInstallOptions
): Promise<AgentHookInstallStatus> {
  const [agent, install] = entry
  try {
    return await install(options)
  } catch (error) {
    console.error(`[agent-hooks] Failed to install ${agent} managed hooks:`, error)
    try {
      onInstallError?.(agent, error)
    } catch (telemetryError) {
      console.error('[agent-hooks] Failed to record install-failure telemetry:', telemetryError)
    }
    return errorStatus(agent, error)
  }
}

// Refresh owned scripts before CLI presence gating; user-wide configs may still invoke them.
export async function refreshManagedAgentHookScripts(
  settings: ManagedHookSettings = null,
  options: Pick<InstallOptions, 'agents'> = {}
): Promise<void> {
  if (readAgentHookAdmissionPhase(settings) !== null && !isAgentStatusHooksEnabled(settings)) {
    return
  }
  const allowed = options.agents ? new Set(options.agents) : null
  for (const [agent, refresh] of MANAGED_AGENT_HOOK_SCRIPT_REFRESHERS) {
    if ((allowed !== null && !allowed.has(agent)) || !isAgentHookWriteAllowed(settings, agent)) {
      continue
    }
    try {
      await refresh()
    } catch (error) {
      console.error(`[agent-hooks] Failed to refresh ${agent} managed script:`, error)
    }
  }
}

export async function installManagedAgentHooks(
  settings: ManagedHookSettings = null,
  options: InstallOptions = {}
): Promise<AgentHookInstallStatus[]> {
  const currentSettings = (): ManagedHookSettings => options.getSettings?.() ?? settings
  await refreshManagedAgentHookScripts(currentSettings(), options)
  const installers = selectedInstallers(options)
  const disabled = new Set(normalizeDisabledTuiAgents(settings?.disabledTuiAgents))
  const eligible = installers.filter(
    ([agent]) => disabled.has(agent) || isAgentHookWriteAllowed(currentSettings(), agent)
  )
  const targets = eligible.flatMap(([agent]) => {
    const target = disabled.has(agent) ? undefined : getManagedAgentHookTarget(agent)
    return target ? [target] : []
  })
  let presenceByAgent
  try {
    presenceByAgent =
      targets.length === 0
        ? {}
        : await detectLocalManagedAgentCliPresence(targets, currentSettings(), {
            shouldHydrateShellPath: options.shouldHydrateShellPath
          })
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    const skipped = eligible.map(([agent]) =>
      disabled.has(agent)
        ? skippedStatus(agent, 'agent_disabled', 'Agent is disabled in Settings.')
        : skippedStatus(agent, 'cli_presence_unknown', detail)
    )
    recordManagedAgentHookOutcomes(skipped)
    return skipped
  }

  const { shouldContinue } = options
  const results: AgentHookInstallStatus[] = []
  const stopped = (agent: AgentHookTarget): boolean => {
    if (!isAgentHookWriteAllowed(currentSettings(), agent)) {
      return true
    }
    if (shouldContinue && !shouldContinue(agent)) {
      results.push(
        skippedStatus(
          agent,
          'hooks_disabled',
          'Agent status hooks were disabled before install completed.'
        )
      )
      return true
    }
    return false
  }
  for (const entry of eligible) {
    const [agent] = entry
    if (disabled.has(agent)) {
      results.push(skippedStatus(agent, 'agent_disabled', 'Agent is disabled in Settings.'))
      continue
    }
    if (stopped(agent)) {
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
    const probed = agent === 'claude' && Boolean(presence.executablePath)
    const cliVersion = probed ? await probeClaudeCliVersion(presence.executablePath!) : null
    if (probed && stopped(agent)) {
      continue
    }
    const latest = currentSettings() ?? settings
    results.push(
      await runInstaller(entry, options.onInstallError, {
        ...(options.userInitiated !== undefined ? { userInitiated: options.userInitiated } : {}),
        ...(cliVersion ? { cliVersion } : {}),
        ...(shouldContinue || options.getSettings
          ? {
              shouldContinue: () =>
                (!shouldContinue || shouldContinue(agent)) &&
                isAgentHookWriteAllowed(currentSettings(), agent)
            }
          : {}),
        ...(latest ? { launchSettings: latest } : {})
      })
    )
  }
  recordManagedAgentHookOutcomes(results)
  return results
}

export async function removeManagedAgentHooks(
  options: RemoveOptions = {}
): Promise<AgentHookInstallStatus[]> {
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

export async function removeManagedAgentHooksAsync(
  options: RemoveOptions = {}
): Promise<AgentHookInstallStatus[]> {
  const allowed = options.agents ? new Set(options.agents) : null
  return await Promise.all(
    MANAGED_AGENT_HOOK_ASYNC_REMOVERS.filter(
      ([agent]) => allowed === null || allowed.has(agent)
    ).map(async ([agent, remove]) => {
      try {
        return await remove()
      } catch (error) {
        return errorStatus(agent, error)
      }
    })
  )
}

export async function getManagedAgentHookStatuses(): Promise<AgentHookInstallStatus[]> {
  return await Promise.all(
    MANAGED_AGENT_HOOK_STATUS_READERS.map(async ([agent, getStatus]) => {
      try {
        return await getStatus()
      } catch (error) {
        return errorStatus(agent, error)
      }
    })
  )
}

export async function applyAgentStatusHooksEnabled(
  enabled: boolean,
  settings: ManagedHookSettings = null,
  options: ApplyOptions = {}
): Promise<AgentHookInstallStatus[]> {
  if (!enabled) {
    if (options.keepSharedEntries) {
      return await getManagedAgentHookStatuses()
    }
    return await removeManagedAgentHooks({
      agents: options.agents,
      launchSettings: settings ?? undefined
    })
  }
  const disabled = normalizeDisabledTuiAgents(settings?.disabledTuiAgents)
    .filter(isManagedAgentHookTarget)
    .filter((agent) => !options.agents || options.agents.includes(agent))
  const installed = await installManagedAgentHooks(settings, options)
  const disabledToRemove = disabled.filter((agent) => !options.shouldContinue?.(agent))
  if (disabledToRemove.length === 0 || options.keepSharedEntries) {
    return installed
  }
  const removed = new Map(
    (
      await removeManagedAgentHooks({
        agents: disabledToRemove,
        launchSettings: settings ?? undefined
      })
    ).map((status) => [status.agent, status])
  )
  return installed.map((status) => removed.get(status.agent) ?? status)
}
