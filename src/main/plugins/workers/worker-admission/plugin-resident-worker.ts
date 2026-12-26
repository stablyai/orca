import type { PluginManifest } from '../../../../shared/plugins/manifest/plugin-manifest'
import {
  isInvalidDiscoveredPlugin,
  type ValidDiscoveredPlugin
} from '../../discovery/plugin-discovery'
import type { PluginEventDeliveryContext } from '../../events/plugin-event-delivery'
import type { PluginService } from '../../plugin-service'

export class PluginUsageResidencyDeferred extends Error {}

/** Hooks and status items already require a worker even without quota reporting. */
export function pluginWorkerResidency(manifest: PluginManifest) {
  if (manifest.main === undefined) {
    return undefined
  }
  const { hooks, statusBarItems, usageProviders } = manifest.contributes
  if (hooks.length || statusBarItems.length) {
    return { keepWarm: true } as const
  }
  return usageProviders.length ? ({ keepWarm: true, usageResident: true } as const) : undefined
}

/** What makes a plugin the one the person approved: a change means a new revision. */
export function pluginApprovedRevision(plugin: ValidDiscoveredPlugin): string {
  const { consentFingerprint, contentHash, consentContentHash, devRevision, rootDir, manifest } =
    plugin
  if (manifest.contributes.usageProviders.length > 0) {
    // Quota readings and the manifest icon must expire together, including for local installs.
    return [
      consentFingerprint,
      contentHash ?? consentContentHash ?? '',
      devRevision ?? '',
      rootDir,
      JSON.stringify(manifest)
    ].join('\n')
  }
  return [consentFingerprint, contentHash ?? '', devRevision ?? '', rootDir].join('\n')
}

export type PluginResidentWorkerContext = Pick<
  PluginEventDeliveryContext,
  'plugins' | 'isRuntimeApproved' | 'ensureWorker'
> & { isEnabled: () => boolean }

/**
 * Starts the workers of enabled plugins that need a resident worker, so the first hooked action
 * never waits on (or slips past) a cold start and status bar items update without an event. Once
 * per approved revision: crash restarts follow the worker manager's own policy, and a worker it
 * marked errored stays down until the plugin changes.
 */
export function createPluginResidentWorkerWarmer(context: PluginResidentWorkerContext): () => void {
  const warmed = new Map<string, string>()
  return () => {
    const resident = context.isEnabled()
      ? context
          .plugins()
          .filter(
            (plugin): plugin is ValidDiscoveredPlugin =>
              !isInvalidDiscoveredPlugin(plugin) &&
              pluginWorkerResidency(plugin.manifest) !== undefined &&
              context.isRuntimeApproved(plugin)
          )
      : []
    const keys = new Set(resident.map((plugin) => plugin.pluginKey))
    for (const pluginKey of warmed.keys()) {
      if (!keys.has(pluginKey)) {
        warmed.delete(pluginKey)
      }
    }
    for (const plugin of resident) {
      const revision = pluginApprovedRevision(plugin)
      if (warmed.get(plugin.pluginKey) === revision) {
        continue
      }
      warmed.set(plugin.pluginKey, revision)
      // Why swallow: ensure records the activation error the plugin page shows.
      void context.ensureWorker(plugin, 'warm').catch((error) => {
        // Capacity can return without a revision change. Real failures retain the restart policy.
        if (
          error instanceof PluginUsageResidencyDeferred &&
          warmed.get(plugin.pluginKey) === revision
        ) {
          warmed.delete(plugin.pluginKey)
        }
      })
    }
  }
}

/** Keeps resident workers started as plugins change. */
export function installPluginResidentWorkerWarmer(
  service: Pick<PluginService, 'eventDelivery' | 'options' | 'onChanged'>
): void {
  service.onChanged(
    createPluginResidentWorkerWarmer({
      ...service.eventDelivery,
      isEnabled: () => service.options.isPluginSystemEnabled()
    })
  )
}
