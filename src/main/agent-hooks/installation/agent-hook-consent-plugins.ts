import { join } from 'node:path'
import {
  isAgentHookInstallAllowed,
  type AgentHookConsentGlobalSettings,
  type PluginAgentHookConsentTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookConsentInstallRow } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent-contract'
import type { AgentHookInstallSkipReason } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { PiAgentKind } from '../../../shared/agent-launch/catalog/pi-agent-kind'
import { normalizeDisabledTuiAgents } from '../../../shared/agent-launch/catalog/tui-agent-selection'
import {
  resolveTuiAgentLaunchEnv,
  type AgentLaunchProfileSettings
} from '../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { openCode2HookService, openCodeHookService } from '../../opencode/status-hooks/hook-service'
import { ORCA_OPENCODE_PLUGIN_FILE } from '../../opencode/status-hooks/overlay-dir-names'
import { ORCA_PI_AGENT_STATUS_EXTENSION_FILE } from '../../pi/managed-extensions/agent-status/agent-status-extension-source'
import { piTitlebarExtensionService } from '../../pi/managed-extensions/titlebar-extension-service'
import {
  resolveAgentHookConsentDisplayPath,
  resolveCanonicalOpenCodeConfigDir,
  resolveCanonicalPiAgentDir,
  shortenHomePath
} from './agent-hook-consent-offer'
import {
  detectLocalTuiAgentCliPresence,
  type LocalCliPresenceByAgent
} from './local-agent-cli-presence'
import { ORCA_OPENCODE2_PLUGIN_FILE, removePluginHookFiles } from './opencode-pi-plugin-hook-files'

const PI_TARGETS: readonly PiAgentKind[] = ['pi', 'omp', 'prime-agent']

export type PluginConsentSettings =
  | (Partial<
      Pick<GlobalSettings, 'agentCmdOverrides' | 'agentStatusHooksEnabled' | 'disabledTuiAgents'>
    > &
      AgentHookConsentGlobalSettings &
      AgentLaunchProfileSettings)
  | null

export type InstallPluginAgentHooksOptions = {
  agents: readonly PluginAgentHookConsentTarget[]
  knownPresentAgents?: readonly PluginAgentHookConsentTarget[]
  shouldContinue: (agent: PluginAgentHookConsentTarget) => boolean
  shouldHydrateShellPath?: boolean
  consentActive?: boolean
  onInstallError?: (agent: PluginAgentHookConsentTarget, error: unknown) => void
  detectPresence?: typeof detectLocalTuiAgentCliPresence
}

const isPi = (agent: PluginAgentHookConsentTarget): agent is PiAgentKind =>
  agent !== 'opencode' && agent !== 'opencode2'

const rowOf = (
  agent: PluginAgentHookConsentTarget,
  state: AgentHookConsentInstallRow['state'],
  managedHooksPresent: boolean,
  configPath = '',
  extra: Partial<Pick<AgentHookConsentInstallRow, 'skipReason' | 'failureKind'>> = {}
): AgentHookConsentInstallRow => ({ agent, state, managedHooksPresent, configPath, ...extra })

function writePluginTarget(
  agent: PluginAgentHookConsentTarget,
  settings: PluginConsentSettings,
  opts: InstallPluginAgentHooksOptions
): AgentHookConsentInstallRow {
  if (!opts.shouldContinue(agent)) {
    return rowOf(agent, 'skipped', false, '', { skipReason: 'hooks_disabled' })
  }
  const launch = settings ?? undefined
  let display = ''
  try {
    if (isPi(agent)) {
      const dir = resolveCanonicalPiAgentDir(agent, launch)
      const target = join(dir, 'extensions', ORCA_PI_AGENT_STATUS_EXTENSION_FILE)
      display = shortenHomePath(target)
      if (
        piTitlebarExtensionService.installManagedExtensions(dir, agent).statusExtensionPath !==
        target
      ) {
        throw new Error(`Could not write canonical ${agent} extension`)
      }
      return rowOf(agent, 'installed', true, display)
    }
    const env = launch ? resolveTuiAgentLaunchEnv(agent, launch) : {}
    const explicit = env.OPENCODE_CONFIG_DIR ?? process.env.OPENCODE_CONFIG_DIR
    const own = env.ORCA_OPENCODE_CONFIG_DIR ?? process.env.ORCA_OPENCODE_CONFIG_DIR
    const configDir = resolveCanonicalOpenCodeConfigDir(agent, launch)
    const file = agent === 'opencode2' ? ORCA_OPENCODE2_PLUGIN_FILE : ORCA_OPENCODE_PLUGIN_FILE
    display = shortenHomePath(join(configDir, 'plugins', file))
    if (explicit && explicit !== own) {
      return rowOf(agent, 'skipped', false, display, { skipReason: 'hooks_disabled' })
    }
    const service = agent === 'opencode2' ? openCode2HookService : openCodeHookService
    return rowOf(
      agent,
      'installed',
      true,
      shortenHomePath(service.installCanonicalPlugin(configDir))
    )
  } catch (error) {
    opts.onInstallError?.(agent, error)
    return rowOf(agent, 'error', false, display, { failureKind: 'write' })
  }
}

export async function installPluginAgentHooks(
  settings: PluginConsentSettings,
  opts: InstallPluginAgentHooksOptions
): Promise<AgentHookConsentInstallRow[]> {
  if (opts.agents.length === 0) {
    return []
  }
  const disabled = new Set(normalizeDisabledTuiAgents(settings?.disabledTuiAgents))
  const allowed = (agent: PluginAgentHookConsentTarget) =>
    isAgentHookInstallAllowed(settings, agent, opts.consentActive)
  const known = opts.knownPresentAgents?.length ? new Set(opts.knownPresentAgents) : null
  const enabled = opts.agents.filter((agent) => !disabled.has(agent) && allowed(agent))
  let presence: LocalCliPresenceByAgent<PluginAgentHookConsentTarget> = {}
  let probeFailed = false
  if (enabled.length > 0) {
    try {
      presence = await (opts.detectPresence ?? detectLocalTuiAgentCliPresence)(enabled, settings, {
        shouldHydrateShellPath: opts.shouldHydrateShellPath
      })
    } catch {
      probeFailed = true
    }
  }
  return opts.agents.map((agent) => {
    const reason: AgentHookInstallSkipReason | null = disabled.has(agent)
      ? 'agent_disabled'
      : !allowed(agent)
        ? 'not_consented'
        : !opts.shouldContinue(agent)
          ? 'hooks_disabled'
          : presence[agent]?.state !== 'found' && !known?.has(agent)
            ? presence[agent]?.state === 'unknown' || probeFailed
              ? 'cli_presence_unknown'
              : 'cli_not_found'
            : null
    return reason
      ? rowOf(agent, 'skipped', false, '', { skipReason: reason })
      : writePluginTarget(agent, settings, opts)
  })
}

export async function removePluginAgentHook(
  agent: PluginAgentHookConsentTarget,
  settings: PluginConsentSettings,
  opts: { consentActive?: boolean } = {}
): Promise<AgentHookConsentInstallRow> {
  const launch = settings ?? undefined
  const display = resolveAgentHookConsentDisplayPath(agent, launch)
  const excludeDirs = isPi(agent)
    ? PI_TARGETS.filter(
        (other) => other !== agent && isAgentHookInstallAllowed(settings, other, opts.consentActive)
      ).map((other) => join(resolveCanonicalPiAgentDir(other, launch), 'extensions'))
    : undefined
  try {
    const removed = await removePluginHookFiles({
      agents: [agent],
      launchSettings: launch,
      excludeDirs
    })
    return removed.some((entry) => entry.error !== null)
      ? rowOf(agent, 'error', true, display, { failureKind: 'write' })
      : rowOf(agent, 'not_installed', false, display)
  } catch {
    return rowOf(agent, 'error', true, display, { failureKind: 'write' })
  }
}
