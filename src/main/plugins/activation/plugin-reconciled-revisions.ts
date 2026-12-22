import {
  isInvalidDiscoveredPlugin,
  type DiscoveredPlugin,
  type ValidDiscoveredPlugin
} from '../discovery/plugin-discovery'
import { pluginPolicyBlockError, type PluginPolicySource } from './plugin-activation-policy'
import type { PluginContentPackRegistry } from '../contributions/plugin-content-pack-registry'
import type { PluginServiceOptions } from '../plugin-service-options'
import { pluginApprovedRevision } from '../workers/worker-admission/plugin-resident-worker'

/** Tracks content-pack readiness and which exact plugin revisions passed reconciliation so
 *  refreshes keep already-reconciled plugins active while new or changed revisions wait. */
export class PluginReconciledRevisions {
  private ready = false
  private revisions = new Map<string, string>()

  constructor(
    private readonly contentPacks: Pick<PluginContentPackRegistry, 'reconcile' | 'error'>,
    private readonly options: PluginPolicySource & Pick<PluginServiceOptions, 'getKeybindings'>
  ) {}

  beginRefresh(): void {
    this.ready = false
  }

  isReconciled(plugin: ValidDiscoveredPlugin): boolean {
    return this.ready || this.revisions.get(plugin.pluginKey) === pluginApprovedRevision(plugin)
  }

  async reconcile(
    discovered: readonly DiscoveredPlugin[],
    isApproved: (plugin: ValidDiscoveredPlugin) => boolean
  ): Promise<void> {
    this.ready = false
    const admitted = discovered.filter(
      (plugin): plugin is ValidDiscoveredPlugin =>
        !isInvalidDiscoveredPlugin(plugin) && isApproved(plugin)
    )
    const admittedKeys = new Set(admitted.map((plugin) => plugin.pluginKey))
    try {
      await this.contentPacks.reconcile(
        discovered,
        (plugin) => admittedKeys.has(plugin.pluginKey),
        this.options.getKeybindings?.()
      )
    } catch (error) {
      this.revisions.clear()
      throw error
    }
    const next = new Map<string, string>()
    for (const plugin of admitted) {
      if (
        !this.contentPacks.error(plugin.pluginKey) &&
        !pluginPolicyBlockError(this.options, plugin.pluginKey)
      ) {
        next.set(plugin.pluginKey, pluginApprovedRevision(plugin))
      }
    }
    this.revisions = next
    this.ready = true
  }
}
