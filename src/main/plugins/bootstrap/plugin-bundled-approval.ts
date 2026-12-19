import {
  normalizePluginConsents,
  normalizePluginIdList
} from '../../../shared/plugins/approval/plugin-consent-state'
import type { Store } from '../../persistence/loading-store/store'
import type { PluginCapabilityKind } from '../../../shared/plugins/capabilities/plugin-capabilities'
import { enableIfDataPlugin } from '../catalog/plugin-one-click-enable'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { applyPluginConsent } from '../activation/plugin-enablement'
import type { PluginService } from '../plugin-service'

/**
 * Shipped code plugins that start enabled, with the only capabilities they may get unreviewed.
 * Why so narrow: enabling runs their worker with the user's full privileges.
 */
const DEFAULT_ENABLED_CODE_PLUGINS: ReadonlyMap<string, readonly PluginCapabilityKind[]> = new Map([
  [
    'quibo.quibo-factory',
    [
      'storage:own',
      'settings:own',
      'workspace:read',
      'workspace:write',
      'notifications:show',
      'factory-workers:chat',
      // Opens the viewer tab for a remote run.
      'terminal:send'
    ]
  ]
])

function isDefaultEnabledCodePlugin(
  plugin: ValidDiscoveredPlugin,
  releaseContentHash: string
): boolean {
  const allowed = DEFAULT_ENABLED_CODE_PLUGINS.get(plugin.pluginKey)
  return (
    allowed !== undefined &&
    !plugin.isDev &&
    plugin.contentHash === releaseContentHash &&
    plugin.manifest.capabilities.every(({ kind }) => allowed.includes(kind))
  )
}

/**
 * Turns on shipped plugins that are content only, as a catalog click would, plus the listed code
 * plugins. One the user turned off stays off, and any other code still waits for review.
 */
export async function approveShippedPlugins(input: {
  /** Hash-verified bundled plugins, by plugin key. */
  contentHashes: Readonly<Record<string, string>>
  /** Read per plugin, so a switch-off made while another is approved still counts. */
  readConsentState: () => {
    consents: Readonly<Record<string, string>>
    disabledPlugins: readonly string[]
  }
  findValidPlugin: (pluginKey: string) => ValidDiscoveredPlugin | null
  approve: (pluginKey: string, reviewedFingerprint: string) => Promise<void>
}): Promise<void> {
  for (const [pluginKey, contentHash] of Object.entries(input.contentHashes)) {
    const plugin = input.findValidPlugin(pluginKey)
    const { consents, disabledPlugins } = input.readConsentState()
    if (
      !plugin ||
      disabledPlugins.includes(pluginKey) ||
      consents[pluginKey] === plugin.consentFingerprint
    ) {
      continue
    }
    try {
      await (isDefaultEnabledCodePlugin(plugin, contentHash)
        ? input.approve(pluginKey, plugin.consentFingerprint)
        : enableIfDataPlugin({
            pluginKey,
            installedFingerprint: plugin.consentFingerprint,
            findValidPlugin: input.findValidPlugin,
            approve: input.approve
          }))
    } catch (error) {
      // Why per plugin: one refused approval must not leave the other shipped plugins off.
      console.warn(`[plugins] failed to turn on bundled ${pluginKey}:`, error)
    }
  }
}

/** Approves shipped plugins against the live settings once discovery has run. */
export async function approveBundledPluginsFromStore(
  store: Store,
  pluginService: PluginService,
  contentHashes: Readonly<Record<string, string>>
): Promise<void> {
  await pluginService.whenReady()
  await approveShippedPlugins({
    contentHashes,
    readConsentState: () => {
      const settings = store.getSettings()
      return {
        consents: normalizePluginConsents(settings.pluginConsents),
        disabledPlugins: normalizePluginIdList(settings.disabledPlugins)
      }
    },
    findValidPlugin: (pluginKey) => pluginService.findValidPlugin(pluginKey),
    approve: (pluginKey, reviewedFingerprint) =>
      applyPluginConsent({
        store,
        pluginService,
        pluginKey,
        reviewedFingerprint,
        decision: 'approve'
      })
  })
}
