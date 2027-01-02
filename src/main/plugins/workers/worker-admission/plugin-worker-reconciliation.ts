import { capabilityKinds } from '#shared/plugins/capabilities/plugin-capabilities'
import type { DiscoveredPlugin, ValidDiscoveredPlugin } from '../../discovery/plugin-discovery'
import { isInvalidDiscoveredPlugin } from '../../discovery/plugin-discovery'
import type { PluginWorkerSpawnSpec } from '../worker-supervision/plugin-worker-startup'
import { buildPluginWorkerSpawnSpec, pluginWorkerSpawnSpecsEqual } from './plugin-worker-spawn-spec'

export function isApprovedWorkerSpec(
  spec: PluginWorkerSpawnSpec,
  plugin: ValidDiscoveredPlugin | null
): boolean {
  return Boolean(
    plugin?.manifest.main &&
    pluginWorkerSpawnSpecsEqual(
      spec,
      buildPluginWorkerSpawnSpec(plugin, capabilityKinds(plugin.manifest.capabilities))
    )
  )
}

export function collectApprovedWorkerSpecs(
  plugins: readonly DiscoveredPlugin[],
  isApproved: (plugin: ValidDiscoveredPlugin) => boolean,
  desktopUsage = false
): ReadonlyMap<string, PluginWorkerSpawnSpec> {
  const specs = new Map<string, PluginWorkerSpawnSpec>()
  for (const plugin of plugins) {
    if (isInvalidDiscoveredPlugin(plugin) || !plugin.manifest.main || !isApproved(plugin)) {
      continue
    }
    specs.set(
      plugin.pluginKey,
      buildPluginWorkerSpawnSpec(
        plugin,
        capabilityKinds(plugin.manifest.capabilities),
        desktopUsage
      )
    )
  }
  return specs
}
