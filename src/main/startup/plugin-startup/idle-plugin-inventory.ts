import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { PluginHostListEntry } from '../../../shared/plugins/plugin-list-entry'
import { isQualifiedPluginKey } from '../../../shared/plugins/frames/plugin-tab-key'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../shared/orca-profiles/orca-cloud-team-policy'
import { isDeviceRestricted } from '../../../shared/orca-profiles/managed-device-policy'
import { getActiveTeamCapabilities } from '../../orca-profiles/cloud-auth/active-team-capabilities'

export function isPluginSystemBlockedByTeamPolicy(): boolean {
  return (
    isDeviceRestricted('disablePlugins') ||
    getActiveTeamCapabilities()?.flags[ORCA_CLOUD_TEAM_POLICY_FLAGS.plugins] === false
  )
}

export function isPluginSystemEffectivelyEnabled(
  settings: Pick<GlobalSettings, 'pluginSystemEnabled'>
): boolean {
  return settings.pluginSystemEnabled === true && !isPluginSystemBlockedByTeamPolicy()
}

export function hasActiveTeamPluginPolicy(): boolean {
  const policy = getActiveTeamCapabilities()?.teamPolicy
  return Boolean(
    policy &&
    (policy.requiredPlugins?.length ||
      policy.requiredPluginRules?.length ||
      policy.internalCatalogs?.length)
  )
}

export async function hasInstalledUserPlugins(userDataPath: string): Promise<boolean> {
  try {
    const entries = await readdir(join(userDataPath, 'plugins'), { withFileTypes: true })
    return entries.some((entry) => entry.isDirectory() && isQualifiedPluginKey(entry.name))
  } catch {
    return false
  }
}

/** Shared read-only inventory for desktop IPC and RPC while plugins are disabled and unloaded. */
export async function listIdlePluginsWhileDisabled(input: {
  userDataPath: string
  appVersion: string
  settings: GlobalSettings
}): Promise<PluginHostListEntry[]> {
  const devPaths = input.settings.devPluginPaths
  if (
    (!Array.isArray(devPaths) || devPaths.length === 0) &&
    !(await hasInstalledUserPlugins(input.userDataPath))
  ) {
    return []
  }
  const { listInstalledPluginsWhileDisabled } =
    await import('../../plugins/discovery/plugin-client-list')
  return listInstalledPluginsWhileDisabled(input)
}
