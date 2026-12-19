import {
  isInvalidDiscoveredPlugin,
  type DiscoveredPlugin,
  type ValidDiscoveredPlugin
} from '../discovery/plugin-discovery'
import { pluginPolicyBlockError, type PluginPolicySource } from './plugin-activation-policy'
import type { PluginContentPackRegistry } from '../contributions/plugin-content-pack-registry'
import type { PluginServiceOptions } from '../plugin-service-options'
import { pluginApprovedRevision } from '../workers/worker-admission/plugin-resident-worker'

/** What the owner does when a content-pack pass throws and no plugin stays active. */
export type PluginFailedPassHooks = {
  stopWorkers: () => Promise<void>
  /** Wakes listeners such as the resident warmer so they drop warmed revisions; no-op once disposed. */
  notifyChanged: () => void
}

/** Tracks content-pack readiness and which exact plugin revisions passed reconciliation so
 *  refreshes keep already-reconciled plugins active while new or changed revisions wait. */
export class PluginReconciledRevisions {
  private ready = false
  private revisions = new Map<string, string>()

  constructor(
    private readonly contentPacks: Pick<PluginContentPackRegistry, 'reconcile' | 'error'>,
    private readonly options: PluginPolicySource & Pick<PluginServiceOptions, 'getKeybindings'>,
    private readonly onFailedPass: PluginFailedPassHooks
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
      // Why: a failed pass leaves no plugin active, so stop every worker to match. Neither cleanup
      // nor a throwing listener may mask the original error.
      await this.onFailedPass.stopWorkers().catch(() => undefined)
      try {
        this.onFailedPass.notifyChanged()
      } catch {
        // The content-pack error below is the one callers need.
      }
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
