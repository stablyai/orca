import type { PluginJsonValue } from '../../../shared/plugins/workers/plugin-host-api'
import type { PluginSettingContribution } from '../../../shared/plugins/contributions/plugin-settings-contribution'
import { pluginSettingDefaults } from '../../../shared/plugins/contributions/plugin-settings-values'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'

type RuntimeDefaults = {
  rootDir: string
  manifest: string
  defaults: Readonly<Record<string, PluginJsonValue>>
}

const runtimeDefaults = new Map<string, RuntimeDefaults>()

export function rememberRuntimeSettingDefaults(
  plugin: ValidDiscoveredPlugin,
  fields: readonly PluginSettingContribution[]
): void {
  runtimeDefaults.set(plugin.pluginKey, {
    rootDir: plugin.rootDir,
    manifest: JSON.stringify(plugin.manifest),
    defaults: Object.freeze(pluginSettingDefaults(fields.filter((field) => !field.secret)))
  })
}

export function readRuntimeSettingDefaults(
  plugin: ValidDiscoveredPlugin
): Readonly<Record<string, PluginJsonValue>> {
  const entry = runtimeDefaults.get(plugin.pluginKey)
  if (
    !entry ||
    entry.rootDir !== plugin.rootDir ||
    entry.manifest !== JSON.stringify(plugin.manifest)
  ) {
    return {}
  }
  return { ...entry.defaults }
}

export function forgetRuntimeSettingDefaults(pluginKey?: string): void {
  if (pluginKey === undefined) {
    runtimeDefaults.clear()
  } else {
    runtimeDefaults.delete(pluginKey)
  }
}
