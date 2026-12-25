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
const nextOrders = new Map<string, number>()
const savedOrders = new Map<string, number>()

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

export function nextRuntimeSettingResolution(pluginKey: string): number {
  const order = (nextOrders.get(pluginKey) ?? 0) + 1
  nextOrders.set(pluginKey, order)
  return order
}

export function rememberRuntimeSettingDefaults(
  plugin: ValidDiscoveredPlugin,
  fields: readonly PluginSettingContribution[],
  order: number,
  keepSecretKeys = false
): void {
  if (order < (savedOrders.get(plugin.pluginKey) ?? 0)) {
    return
  }
  const previous = keepSecretKeys ? (currentEntry(plugin)?.secretKeys ?? []) : []
  const secretKeys = [
    ...new Set([...previous, ...fields.filter((field) => field.secret).map((field) => field.key)])
  ]
  runtimeDefaults.set(plugin.pluginKey, {
    rootDir: plugin.rootDir,
    manifest: JSON.stringify(plugin.manifest),
    devRevision: plugin.devRevision ?? null,
    defaults: Object.freeze(pluginSettingDefaults(fields.filter((field) => !field.secret))),
    secretKeys: Object.freeze(secretKeys)
  })
  savedOrders.set(plugin.pluginKey, order)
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

export function forgetRuntimeSettingDefaults(pluginKey?: string, order?: number): void {
  if (pluginKey === undefined) {
    runtimeDefaults.clear()
  } else {
    if (order !== undefined && order < (savedOrders.get(pluginKey) ?? 0)) {
      return
    }
    runtimeDefaults.delete(pluginKey)
    if (order !== undefined) {
      savedOrders.set(pluginKey, Math.max(savedOrders.get(pluginKey) ?? 0, order))
    }
  }
}
