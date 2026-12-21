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
  runManagedAgentHookCleanup,
  type ManagedAgentHookCleanupOptions,
  type ManagedAgentHookCleanupResult,
  type ManagedAgentHookRemoveOptions
} from './managed-agent-hook-cleanup'
export {
  getManagedAgentHookStatuses,
  removeManagedAgentHooksAsync,
  type ManagedAgentHookCleanupOptions,
  type ManagedAgentHookCleanupResult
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

type ManagedHookSettings =
  | (Partial<
      Pick<GlobalSettings, 'agentCmdOverrides' | 'agentStatusHooksEnabled' | 'disabledTuiAgents'>
    > &
      AgentHookConsentGlobalSettings &
      AgentLaunchProfileSettings)
  | null

type InstallOptions = {
  /** Set only for an explicit user action, never for startup reconciliation. */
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

type ApplyOptions = InstallOptions & {
  /** Off means skip, never remove: another Orca's panes run on these same user-global entries. */
  keepSharedEntries?: boolean
}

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

function selectedInstallers(options: InstallOptions): readonly ManagedAgentHookInstaller[] {
  if (!options.agents) {
    return MANAGED_AGENT_HOOK_INSTALLERS
  }
  const allowed = new Set(options.agents)
  return MANAGED_AGENT_HOOK_INSTALLERS.filter(([agent]) => allowed.has(agent))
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
  const consentProfile = isAgentHookConsentProfile(settings, options.consentActive)
  const isAllowed = (agent: AgentHookTarget) =>
    isAgentHookInstallAllowed(settings, agent, options.consentActive)
  await refreshExistingManagedScripts(options, isAllowed, consentProfile)
  const installers = selectedInstallers(options)
  const disabled = new Set(normalizeDisabledTuiAgents(settings?.disabledTuiAgents))
  const enabledInstallers = installers.filter(([agent]) => !disabled.has(agent) && isAllowed(agent))
  const targets = enabledInstallers.flatMap(([agent]) => {
    const target = getManagedAgentHookTarget(agent)
    return target ? [target] : []
  })
  const known = consentProfile ? new Set(options.knownPresentAgents) : null
  let presenceByAgent: LocalCliPresenceByAgent<AgentHookTarget> = {}
  let presenceErrorDetail: string | null = options.presenceErrorDetail ?? null
  try {
    presenceByAgent =
      options.presenceByAgent ??
      (targets.length === 0 && installers.some(([agent]) => !isAllowed(agent))
        ? {}
        : await detectLocalManagedAgentCliPresence(targets, settings, {
            shouldHydrateShellPath: options.shouldHydrateShellPath
          }))
  } catch (error) {
    presenceErrorDetail = error instanceof Error ? error.message : String(error)
  }

  const { shouldContinue } = options
  const results: AgentHookInstallStatus[] = []
  for (const entry of installers) {
    const [agent] = entry
    if (disabled.has(agent)) {
      results.push(skippedStatus(agent, 'agent_disabled', 'Agent is disabled in Settings.'))
      continue
    }
    if (!isAllowed(agent)) {
      results.push(skippedStatus(agent, 'not_consented', AGENT_HOOK_NOT_CONSENTED_DETAIL))
      continue
    }
    if (presenceErrorDetail !== null && !known?.has(agent)) {
      results.push(skippedStatus(agent, 'cli_presence_unknown', presenceErrorDetail))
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
    if (presence?.state !== 'found' && !known?.has(agent)) {
      results.push(
        skippedStatus(
          agent,
          presence?.state === 'unknown' ? 'cli_presence_unknown' : 'cli_not_found',
          'CLI not found; managed hook install skipped.'
        )
      )
      continue
    }
    const claudeExe =
      agent === 'claude' && presence?.state === 'found' ? presence.executablePath : null
    const cliVersion = claudeExe ? await probeClaudeCliVersion(claudeExe) : null
    if (consentProfile && claudeExe && shouldContinue && !shouldContinue(agent)) {
      const detail = 'Agent status hooks were disabled before install completed.'
      results.push(skippedStatus(agent, 'hooks_disabled', detail))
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
  runManagedAgentHookCleanup(options, { removeSync: removeManagedAgentHooks })

export async function applyAgentStatusHooksEnabled(
  enabled: boolean,
  settings: ManagedHookSettings = null,
  options: ApplyOptions = {}
): Promise<AgentHookInstallStatus[]> {
  const consent = isAgentHookConsentProfile(settings, options.consentActive)
  const isAllowed = (agent: AgentHookTarget) =>
    isAgentHookInstallAllowed(settings, agent, options.consentActive)
  const remove = (agents: readonly AgentHookTarget[] | undefined, keepSharedEntries?: boolean) => {
    const base = { agents, launchSettings: settings ?? undefined }
    return consent
      ? cleanupManagedAgentHooks({ ...base, keepSharedEntries }).then((r) => r.statuses)
      : removeManagedAgentHooks(base)
  }
  if (!enabled) {
    if (consent && readAgentHookPrompt(settings) === null) {
      return []
    }
    return !consent && options.keepSharedEntries
      ? await getManagedAgentHookStatuses()
      : await remove(options.agents, options.keepSharedEntries)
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
  const removed = new Map((await remove(disabledToRemove)).map((status) => [status.agent, status]))
  return installed.map((status) => removed.get(status.agent) ?? status)
}
