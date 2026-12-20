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
import {
  getManagedAgentHookTarget,
  isManagedAgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/managed-agent-hook-targets'
import { normalizeDisabledTuiAgents } from '../../../shared/agent-launch/catalog/tui-agent-selection'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { AgentLaunchProfileSettings } from '../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { probeClaudeCliVersion } from '../../claude/cli-capabilities/claude-hook-event-versions'
import {
  detectLocalManagedAgentCliPresence,
  type LocalCliPresenceByAgent
} from './local-agent-cli-presence'
import {
  getManagedAgentHookStatuses,
  removeManagedAgentHooksAsync,
  runManagedAgentHookCleanup,
  type ManagedAgentHookCleanupOptions,
  type ManagedAgentHookCleanupResult,
  type ManagedAgentHookRemoveOptions
} from './managed-agent-hook-cleanup'
import {
  MANAGED_AGENT_HOOK_INSTALLERS,
  MANAGED_AGENT_HOOK_REMOVERS,
  MANAGED_AGENT_HOOK_SCRIPT_REFRESHERS,
  type ManagedAgentHookInstaller,
  type ManagedAgentHookInstallOptions
} from './managed-agent-hook-registry'
import {
  AGENT_HOOK_NOT_CONSENTED_DETAIL,
  clearManagedAgentHookOutcomes,
  recordManagedAgentHookOutcomes
} from './managed-agent-hook-status-report'

export {
  getManagedAgentHookStatuses,
  removeManagedAgentHooksAsync,
  type ManagedAgentHookCleanupOptions,
  type ManagedAgentHookCleanupResult
}

type ManagedHookSettings =
  | (Partial<
      Pick<GlobalSettings, 'agentCmdOverrides' | 'agentStatusHooksEnabled' | 'disabledTuiAgents'>
    > &
      AgentHookConsentGlobalSettings &
      AgentLaunchProfileSettings)
  | null

type InstallOptions = {
  userInitiated?: boolean
  shouldHydrateShellPath?: boolean
  onInstallError?: (agent: AgentHookTarget, error: unknown) => void
  shouldContinue?: (agent: AgentHookTarget) => boolean
  agents?: readonly AgentHookTarget[]
  knownPresentAgents?: readonly AgentHookTarget[]
  presenceByAgent?: LocalCliPresenceByAgent<AgentHookTarget>
  presenceErrorDetail?: string | null
  consentActive?: boolean
}

type ApplyOptions = InstallOptions & { keepSharedEntries?: boolean }
export type StartupManagedHookAction = 'install' | 'skip'

// Settings are per profile but hooks are user-global; startup removal would break other instances.
export function resolveStartupManagedHookAction(
  settings: ManagedHookSettings,
  consentActive?: boolean
): StartupManagedHookAction {
  return isLocalAgentStatusHooksEnabled(settings, consentActive) ? 'install' : 'skip'
}

function errorStatus(agent: AgentHookTarget, error: unknown): AgentHookInstallStatus {
  return {
    agent,
    state: 'error',
    configPath: '',
    managedHooksPresent: false,
    detail: error instanceof Error ? error.message : String(error)
  }
}

function skippedStatus(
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

const DISABLED_DETAIL = 'Agent status hooks were disabled before install completed.'

function selectedInstallers(options: InstallOptions): readonly ManagedAgentHookInstaller[] {
  if (!options.agents) {
    return MANAGED_AGENT_HOOK_INSTALLERS
  }
  const allowed = new Set(options.agents)
  return MANAGED_AGENT_HOOK_INSTALLERS.filter(([agent]) => allowed.has(agent))
}

function reportInstallError(
  agent: AgentHookTarget,
  error: unknown,
  onInstallError: InstallOptions['onInstallError']
): AgentHookInstallStatus {
  console.error(`[agent-hooks] Failed to install ${agent} managed hooks:`, error)
  try {
    onInstallError?.(agent, error)
  } catch (telemetryError) {
    console.error('[agent-hooks] Failed to record install-failure telemetry:', telemetryError)
  }
  return errorStatus(agent, error)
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
    return reportInstallError(agent, error, onInstallError)
  }
}

// Refresh owned scripts before CLI presence gating; user-wide configs may still invoke them.
async function refreshExistingManagedScripts(
  options: InstallOptions,
  isAllowed: (agent: AgentHookTarget) => boolean,
  consentProfile: boolean
): Promise<void> {
  const allowed = options.agents ? new Set(options.agents) : null
  for (const [agent, refresh] of MANAGED_AGENT_HOOK_SCRIPT_REFRESHERS) {
    if ((allowed !== null && !allowed.has(agent)) || !isAllowed(agent)) {
      continue
    }
    try {
      if (!consentProfile || options.shouldContinue?.(agent) !== false) {
        await refresh()
      }
    } catch (error) {
      console.error(`[agent-hooks] Failed to refresh ${agent} managed script:`, error)
    }
  }
}

export async function installManagedAgentHooks(
  settings: ManagedHookSettings = null,
  options: InstallOptions = {}
): Promise<AgentHookInstallStatus[]> {
  const { consentActive, shouldContinue } = options
  const consentProfile = isAgentHookConsentProfile(settings, consentActive)
  const isAllowed = (a: AgentHookTarget) => isAgentHookInstallAllowed(settings, a, consentActive)
  await refreshExistingManagedScripts(options, isAllowed, consentProfile)
  const installers = selectedInstallers(options)
  const disabled = new Set(normalizeDisabledTuiAgents(settings?.disabledTuiAgents))
  const targets = installers
    .filter(([agent]) => !disabled.has(agent) && isAllowed(agent))
    .flatMap(([agent]) => getManagedAgentHookTarget(agent) ?? [])
  const known = consentProfile ? new Set(options.knownPresentAgents) : null
  let presenceByAgent: LocalCliPresenceByAgent<AgentHookTarget> = options.presenceByAgent ?? {}
  let presenceErrorDetail: string | null = options.presenceErrorDetail ?? null
  if (options.presenceByAgent === undefined) {
    const detectOpts = { shouldHydrateShellPath: options.shouldHydrateShellPath }
    try {
      if (targets.length > 0 || installers.every(([agent]) => isAllowed(agent))) {
        presenceByAgent = await detectLocalManagedAgentCliPresence(targets, settings, detectOpts)
      }
    } catch (error) {
      presenceErrorDetail = error instanceof Error ? error.message : String(error)
    }
  }

  const stopIfDisabled = (agent: AgentHookTarget): AgentHookInstallStatus | null => {
    try {
      return shouldContinue && !shouldContinue(agent)
        ? skippedStatus(agent, 'hooks_disabled', DISABLED_DETAIL)
        : null
    } catch (error) {
      if (!consentProfile) {
        throw error
      }
      return reportInstallError(agent, error, options.onInstallError)
    }
  }
  const results: AgentHookInstallStatus[] = []
  for (const entry of installers) {
    const [agent] = entry
    const presence = presenceByAgent[agent]
    const skip = disabled.has(agent)
      ? skippedStatus(agent, 'agent_disabled', 'Agent is disabled in Settings.')
      : !isAllowed(agent)
        ? skippedStatus(agent, 'not_consented', AGENT_HOOK_NOT_CONSENTED_DETAIL)
        : presenceErrorDetail !== null && !known?.has(agent)
          ? skippedStatus(agent, 'cli_presence_unknown', presenceErrorDetail)
          : (stopIfDisabled(agent) ??
            (presence?.state !== 'found' && !known?.has(agent)
              ? skippedStatus(
                  agent,
                  presence?.state === 'unknown' ? 'cli_presence_unknown' : 'cli_not_found',
                  'CLI not found; managed hook install skipped.'
                )
              : null))
    if (skip) {
      results.push(skip)
      continue
    }
    const claudeExe =
      agent === 'claude' && presence?.state === 'found' ? presence.executablePath : null
    const cliVersion = claudeExe ? await probeClaudeCliVersion(claudeExe) : null
    const postStop = consentProfile && claudeExe ? stopIfDisabled(agent) : null
    if (postStop) {
      results.push(postStop)
      continue
    }
    results.push(
      await runInstaller(entry, options.onInstallError, {
        ...(options.userInitiated !== undefined ? { userInitiated: options.userInitiated } : {}),
        ...(cliVersion ? { cliVersion } : {}),
        ...(shouldContinue && (agent !== 'claude' || consentProfile)
          ? { shouldContinue: () => shouldContinue(agent) }
          : {}),
        ...(settings ? { launchSettings: settings } : {})
      })
    )
  }
  recordManagedAgentHookOutcomes(results)
  return results
}

export async function removeManagedAgentHooks(
  options: ManagedAgentHookRemoveOptions = {}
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

export const cleanupManagedAgentHooks = (
  options: ManagedAgentHookCleanupOptions = {}
): Promise<ManagedAgentHookCleanupResult> =>
  runManagedAgentHookCleanup(options, removeManagedAgentHooks)

export async function applyAgentStatusHooksEnabled(
  enabled: boolean,
  settings: ManagedHookSettings = null,
  options: ApplyOptions = {}
): Promise<AgentHookInstallStatus[]> {
  const isAllowed = (agent: AgentHookTarget) =>
    isAgentHookInstallAllowed(settings, agent, options.consentActive)
  if (!enabled) {
    if (
      isAgentHookConsentProfile(settings, options.consentActive) &&
      readAgentHookPrompt(settings) === null
    ) {
      return []
    }
    const { statuses } = await cleanupManagedAgentHooks({
      agents: options.agents,
      launchSettings: settings ?? undefined,
      keepSharedEntries: options.keepSharedEntries
    })
    return statuses
  }
  const disabled = normalizeDisabledTuiAgents(settings?.disabledTuiAgents)
    .filter(isManagedAgentHookTarget)
    .filter((agent) => !options.agents || options.agents.includes(agent))
  const installed = await installManagedAgentHooks(settings, options)
  const disabledToRemove = disabled.filter(
    (agent) => !options.shouldContinue?.(agent) && isAllowed(agent)
  )
  if (disabledToRemove.length === 0 || options.keepSharedEntries) {
    return installed
  }
  const { statuses: removedStatuses } = await cleanupManagedAgentHooks({
    agents: disabledToRemove,
    launchSettings: settings ?? undefined
  })
  const removed = new Map(removedStatuses.map((status) => [status.agent, status]))
  return installed.map((status) => removed.get(status.agent) ?? status)
}
