import {
  getPluginActivationState,
  type PluginActivationState,
  type PluginConsentLists
} from '#shared/plugins/approval/plugin-consent-state'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import type { PluginServiceOptions } from '../plugin-service-options'
import { chatAppApprovalNotice } from '../chat-apps/chat-app-approval'
import {
  isRequiredTeamPluginInstall,
  teamDevelopmentPluginError
} from '../installation/plugin-team-install-policy'
import { requiredPluginInstallError } from '../installation/required-plugin-release-policy'
import type { PluginRunState } from '../workers/worker-supervision/plugin-supervisor'

export function installedPluginReleasePolicyError(plugin: ValidDiscoveredPlugin): string | null {
  return plugin.isDev
    ? teamDevelopmentPluginError(plugin.pluginKey)
    : requiredPluginInstallError(
        plugin.teamPolicyInstall ?? {
          pluginKey: plugin.pluginKey,
          version: plugin.manifest.version
        }
      )
}

export function snapshotPluginConsentLists(
  source: Pick<
    PluginServiceOptions,
    'getPluginConsents' | 'getDisabledPlugins' | 'getRequiredPlugins'
  >
): PluginConsentLists {
  const required = source.getRequiredPlugins?.()
  return {
    pluginConsents: source.getPluginConsents(),
    disabledPlugins: source.getDisabledPlugins(),
    ...(required?.length ? { requiredPlugins: required } : {})
  }
}

export function isPluginApproved(
  enabled: boolean,
  plugin: ValidDiscoveredPlugin,
  lists: PluginConsentLists
): boolean {
  return enabled && installedPluginActivationState(plugin, lists) === 'approved'
}

function installedPluginActivationState(
  plugin: ValidDiscoveredPlugin,
  lists: PluginConsentLists
): PluginActivationState {
  return chatAppApprovalNotice(plugin) ? 'disabled' : consentedActivationState(plugin, lists)
}

function consentedActivationState(
  plugin: ValidDiscoveredPlugin,
  lists: PluginConsentLists
): PluginActivationState {
  if (installedPluginReleasePolicyError(plugin)) {
    return 'disabled'
  }
  return getPluginActivationState(
    plugin.pluginKey,
    plugin.consentFingerprint,
    lists,
    isRequiredTeamPluginInstall(plugin.teamPolicyInstall)
  )
}

/** The settings every plugin policy decision reads. */
export type PluginPolicySource = Pick<
  PluginServiceOptions,
  | 'isPluginSystemEnabled'
  | 'getPluginConsents'
  | 'getDisabledPlugins'
  | 'getPluginKillListEntry'
  | 'getRequiredPlugins'
>

/** Live consent state. The feature flag is an authority boundary, not only a discovery hint:
 *  callers fail closed immediately even before async reconciliation ends. */
export function livePluginActivationState(
  source: PluginPolicySource,
  plugin: ValidDiscoveredPlugin
): PluginActivationState {
  if (!source.isPluginSystemEnabled() || source.getPluginKillListEntry?.(plugin.pluginKey)) {
    return 'disabled'
  }
  return installedPluginActivationState(plugin, snapshotPluginConsentLists(source))
}

/** Whether the person has this plugin on, also while Orca holds back its version: a checked one that
 *  replaces it goes on where it stopped. */
export function isPluginApprovedByUser(
  source: PluginPolicySource,
  plugin: ValidDiscoveredPlugin
): boolean {
  return (
    source.isPluginSystemEnabled() &&
    !source.getPluginKillListEntry?.(plugin.pluginKey) &&
    consentedActivationState(plugin, snapshotPluginConsentLists(source)) === 'approved'
  )
}

/** Why the plugin may not run despite consent: Orca's safety list. Full access needs only consent. */
export function pluginPolicyBlockError(
  source: PluginPolicySource,
  pluginKey: string
): string | null {
  const blocked = source.getPluginKillListEntry?.(pluginKey)
  if (!blocked) {
    return null
  }
  return blocked.team ? blocked.reason : `Blocked by Orca's plugin safety list: ${blocked.reason}`
}

export type PluginHealth = {
  workerState: (pluginKey: string) => { state: PluginRunState }
  activationError: (pluginKey: string) => string | null
}

/** Errored: the worker crashed out or activation failed. */
export function isPluginErrored(plugins: PluginHealth, pluginKey: string): boolean {
  return (
    plugins.workerState(pluginKey).state === 'errored' ||
    Boolean(plugins.activationError(pluginKey))
  )
}
