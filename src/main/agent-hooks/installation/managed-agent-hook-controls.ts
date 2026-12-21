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
  type ManagedAgentHookInstallOptions,
  type ManagedAgentHookScriptRefreshOptions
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
  cleanupOnly?: boolean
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
export function resolveStartupManagedHookAction(
  settings: ManagedHookSettings
): StartupManagedHookAction {
  return isAgentStatusHooksEnabled(settings) ? 'install' : 'skip'
}

export function shouldContinueManagedHookStartup(
  isQuitting: boolean,
  settings: ManagedHookSettings,
  agent: AgentHookTarget
): boolean {
  return !isQuitting && isAgentStatusHooksEnabledForAgent(settings, agent)
}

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

function selectedInstallers(options: InstallOptions): readonly ManagedAgentHookInstaller[] {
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

type RefreshOptions = Pick<InstallOptions, 'agents' | 'getSettings'> &
  ManagedAgentHookScriptRefreshOptions

// Refresh owned scripts before CLI presence gating; user-wide configs may still invoke them.
export async function refreshManagedAgentHookScripts(
  settings: ManagedHookSettings = null,
  options: RefreshOptions = {}
): Promise<void> {
  const readLive = readAgentHookAdmissionPhase(settings) === null ? undefined : options.getSettings
  for (const [agent, refresh] of MANAGED_AGENT_HOOK_SCRIPT_REFRESHERS) {
    if (
      (options.agents && !options.agents.includes(agent)) ||
      !isAgentHookWriteAllowed(readLive?.() ?? settings, agent)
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

export async function installManagedAgentHooks(
  settings: ManagedHookSettings = null,
  options: InstallOptions = {}
): Promise<AgentHookInstallStatus[]> {
  const readLive = readAgentHookAdmissionPhase(settings) === null ? undefined : options.getSettings
  const currentSettings = (): ManagedHookSettings => readLive?.() ?? settings
  await refreshManagedAgentHookScripts(currentSettings(), options)
  const latestAfterRefresh = currentSettings()
  const disabled = new Set(normalizeDisabledTuiAgents(latestAfterRefresh?.disabledTuiAgents))
  const eligible = selectedInstallers(options).filter(
    ([agent]) => disabled.has(agent) || isAgentHookWriteAllowed(latestAfterRefresh, agent)
  )
  const targets = eligible.flatMap(([agent]) =>
    disabled.has(agent) ? [] : (getManagedAgentHookTarget(agent) ?? [])
  )
  let presenceByAgent
  try {
    presenceByAgent =
      targets.length === 0 && readAgentHookAdmissionPhase(latestAfterRefresh) !== null
        ? {}
        : await detectLocalManagedAgentCliPresence(targets, latestAfterRefresh, {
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
  const continueAgent = (agent: AgentHookTarget): boolean => {
    if (!isAgentHookWriteAllowed(currentSettings(), agent)) {
      return false
    }
    if (!shouldContinue || shouldContinue(agent)) {
      return true
    }
    const msg = 'Agent status hooks were disabled before install completed.'
    results.push(skippedStatus(agent, 'hooks_disabled', msg))
    return false
  }
  for (const entry of eligible) {
    const [agent] = entry
    if (disabled.has(agent)) {
      results.push(skippedStatus(agent, 'agent_disabled', 'Agent is disabled in Settings.'))
      continue
    }
    if (!continueAgent(agent)) {
      continue
    }
    const presence = presenceByAgent[agent]
    if (presence?.state !== 'found') {
      const reason = presence?.state === 'unknown' ? 'cli_presence_unknown' : 'cli_not_found'
      results.push(skippedStatus(agent, reason, 'CLI not found; managed hook install skipped.'))
      continue
    }
    const cliVersion =
      agent === 'claude' && presence.executablePath
        ? await probeClaudeCliVersion(presence.executablePath)
        : null
    if (readLive && agent === 'claude' && presence.executablePath && !continueAgent(agent)) {
      continue
    }
    const latest = currentSettings()
    const keepInstalling = readLive
      ? () => (shouldContinue?.(agent) ?? true) && isAgentHookWriteAllowed(currentSettings(), agent)
      : shouldContinue && agent !== 'codex'
        ? () => shouldContinue(agent)
        : undefined
    results.push(
      await runInstaller(entry, options.onInstallError, {
        ...(options.userInitiated !== undefined ? { userInitiated: options.userInitiated } : {}),
        ...(cliVersion ? { cliVersion } : {}),
        ...(keepInstalling ? { shouldContinue: keepInstalling } : {}),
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
    return options.keepSharedEntries
      ? await getManagedAgentHookStatuses()
      : await removeManagedAgentHooks({
          agents: options.agents,
          launchSettings: settings ?? undefined
        })
  }
  const disabled = normalizeDisabledTuiAgents(settings?.disabledTuiAgents)
    .filter(isManagedAgentHookTarget)
    .filter((agent) => !options.agents || options.agents.includes(agent))
  const installed = options.cleanupOnly ? [] : await installManagedAgentHooks(settings, options)
  const disabledToRemove = options.shouldContinue
    ? disabled.filter((agent) => !options.shouldContinue?.(agent))
    : disabled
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
