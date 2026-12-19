import type { PluginJsonValue } from '../../../shared/plugins/workers/plugin-host-api'
import type { PluginSettingContribution } from '../../../shared/plugins/contributions/plugin-settings-contribution'
import { pluginSettingDefaults } from '../../../shared/plugins/contributions/plugin-settings-values'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'

type RuntimeDefaults = {
  rootDir: string
  manifest: string
  devRevision: string | null
  defaults: Readonly<Record<string, PluginJsonValue>>
  secretKeys: readonly string[]
}

const runtimeDefaults = new Map<string, RuntimeDefaults>()

function currentEntry(plugin: ValidDiscoveredPlugin): RuntimeDefaults | undefined {
  const entry = runtimeDefaults.get(plugin.pluginKey)
  if (
    !entry ||
    entry.rootDir !== plugin.rootDir ||
    entry.manifest !== JSON.stringify(plugin.manifest) ||
    entry.devRevision !== (plugin.devRevision ?? null)
  ) {
    return undefined
  }
  return entry
}

export function rememberRuntimeSettingDefaults(
  plugin: ValidDiscoveredPlugin,
  fields: readonly PluginSettingContribution[]
): void {
  runtimeDefaults.set(plugin.pluginKey, {
    rootDir: plugin.rootDir,
    manifest: JSON.stringify(plugin.manifest),
    devRevision: plugin.devRevision ?? null,
    defaults: Object.freeze(pluginSettingDefaults(fields.filter((field) => !field.secret))),
    secretKeys: Object.freeze(fields.filter((field) => field.secret).map((field) => field.key))
  })
}

export function readRuntimeSettingDefaults(
  plugin: ValidDiscoveredPlugin
): Readonly<Record<string, PluginJsonValue>> {
  const entry = currentEntry(plugin)
  if (!entry) {
    return {}
  }
  return { ...entry.defaults }
}

export function readRuntimeSettingSecretKeys(plugin: ValidDiscoveredPlugin): readonly string[] {
  return currentEntry(plugin)?.secretKeys ?? []
}

export function forgetRuntimeSettingDefaults(pluginKey?: string): void {
  if (pluginKey === undefined) {
    runtimeDefaults.clear()
  } else {
    runtimeDefaults.delete(pluginKey)
  }
}
