import type { PluginStatusBarItemPatch } from '#shared/plugins/contributions/plugin-status-bar-item-contribution'
type Overrides<T> = Readonly<Record<string, Readonly<Record<string, T>>>>

/** Which install of a plugin set the changes: a new folder, manifest (an update) or dev code
 *  edit (a worker restart) starts over. */
export function pluginStatusBarRevision(plugin: {
  rootDir: string
  manifest: unknown
  devRevision?: string | null
}): string {
  return `${plugin.rootDir}\0${JSON.stringify(plugin.manifest)}\0${plugin.devRevision ?? ''}`
}

/** Per-install display state. Replacing snapshots keeps renderer selectors stable for unchanged items. */
export class PluginContributionState<T> {
  private overrides: Overrides<T> = {}
  private readonly revisions = new Map<string, string>()
  private readonly listeners = new Set<(overrides: Overrides<T>) => void>()

  protected items(pluginKey: string, revision: string): Readonly<Record<string, T>> {
    return this.revisions.get(pluginKey) === revision ? this.overrides[pluginKey] : {}
  }

  replace(pluginKey: string, revision: string, itemId: string, value: T | null): void {
    const items = { ...this.items(pluginKey, revision) }
    if (value === null) {
      if (!Object.hasOwn(items, itemId)) {
        return
      }
      delete items[itemId]
    } else {
      items[itemId] = value
    }
    this.revisions.set(pluginKey, revision)
    this.overrides = { ...this.overrides, [pluginKey]: items }
    this.emit()
  }

  /** Drops changes of plugins now disabled, removed or updated (`revisionOf` null or different),
   *  so a re-enabled plugin starts from its manifest values. */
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

  snapshot(): Overrides<T> {
    return this.overrides
  }

  onChanged(listener: (overrides: Overrides<T>) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener(this.overrides)
    }
  }
}

export class PluginStatusBarState extends PluginContributionState<PluginStatusBarItemPatch> {
  update(
    pluginKey: string,
    revision: string,
    itemId: string,
    patch: PluginStatusBarItemPatch
  ): void {
    this.replace(pluginKey, revision, itemId, {
      ...this.items(pluginKey, revision)[itemId],
      ...patch
    })
  }
}
