import type { PluginUsageProviderPatch } from '#shared/plugins/contributions/plugin-usage-provider-contribution'
import type { PluginUsageProviderOverrides } from '#shared/plugins/contributions/plugin-usage-provider-state'
import { pluginStatusBarRevision } from '../status-bar/plugin-status-bar-state'

export const pluginUsageProviderRevision = pluginStatusBarRevision

/**
 * Merges a worker's `usageProvider.update` patch onto the previous reading for that provider.
 * Status transitions to `ok` clear stale errors/failureKinds unless explicitly re-reported.
 */
export function mergePluginUsageProviderPatch(
  previous: PluginUsageProviderPatch | undefined,
  patch: PluginUsageProviderPatch
): PluginUsageProviderPatch {
  const merged: PluginUsageProviderPatch = { ...previous, ...patch }
  if (patch.status === 'ok') {
    if (patch.error === undefined) {
      merged.error = null
    }
    if (patch.failureKind === undefined) {
      merged.failureKind = null
    }
  }
  return merged
}

/** What workers publish for their contributed usage providers. Session-only. */
export class PluginUsageProviderState {
  private overrides: PluginUsageProviderOverrides = {}
  private readonly revisions = new Map<string, string>()
  private readonly listeners = new Set<(overrides: PluginUsageProviderOverrides) => void>()

  update(
    pluginKey: string,
    revision: string,
    providerId: string,
    patch: PluginUsageProviderPatch
  ): void {
    const providers = this.revisions.get(pluginKey) === revision ? this.overrides[pluginKey] : {}
    this.revisions.set(pluginKey, revision)
    const merged = mergePluginUsageProviderPatch(providers?.[providerId], patch)
    // Why replace, not mutate: listeners and the renderer compare snapshots by identity.
    this.overrides = { ...this.overrides, [pluginKey]: { ...providers, [providerId]: merged } }
    this.emit()
  }

  /** Drops readings of plugins now disabled, removed or updated (`revisionOf` null or different). */
  prune(revisionOf: (pluginKey: string) => string | null): void {
    const stale = [...this.revisions].filter(([key, revision]) => revisionOf(key) !== revision)
    if (stale.length === 0) {
      return
    }
    const next = { ...this.overrides }
    for (const [key] of stale) {
      this.revisions.delete(key)
      delete next[key]
    }
    this.overrides = next
    this.emit()
  }

  snapshot(): PluginUsageProviderOverrides {
    return this.overrides
  }

  onChanged(listener: (overrides: PluginUsageProviderOverrides) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener(this.overrides)
    }
  }
}
