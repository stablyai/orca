import {
  PLUGIN_WORKSPACE_ITEM_WORKSPACES_LIMIT,
  type PluginWorkspaceItem,
  type PluginWorkspaceItemEntry,
  type PluginWorkspaceItemsPatch,
  type PluginWorkspaceItemsSnapshot
} from '../../../shared/plugins/contributions/plugin-workspace-item-contribution'

type MutablePatch = Record<string, Readonly<Record<string, PluginWorkspaceItemEntry>> | null>

/** Which install of a plugin published items: a new folder, manifest, contentHash, or dev edit resets them. */
export function pluginWorkspaceItemsRevision(plugin: {
  rootDir: string
  manifest: unknown
  contentHash?: string | null
  devRevision?: string | null
}): string {
  return `${plugin.rootDir}\0${plugin.contentHash ?? ''}\0${JSON.stringify(plugin.manifest)}\0${plugin.devRevision ?? ''}`
}

/** Session-only workspace sidebar items published by workers, grouped by workspace id. */
export class PluginWorkspaceItemsState {
  private byWorkspace: Record<string, Record<string, PluginWorkspaceItemEntry>> = {}
  private readonly revisions = new Map<string, string>()
  private readonly workspacesByPlugin = new Map<string, Set<string>>()
  private readonly listeners = new Set<(patch: PluginWorkspaceItemsPatch) => void>()

  /** Replaces items for `(pluginKey, providerId, workspaceId)`. Returns `'workspace_limit'` when
   *  the plugin already tracks 200 other workspaces. */
  set(
    pluginKey: string,
    revision: string,
    workspaceId: string,
    providerId: string,
    items: readonly PluginWorkspaceItem[]
  ): 'ok' | 'workspace_limit' {
    const patch: MutablePatch = {}
    if (this.revisions.get(pluginKey) !== revision) {
      this.dropPluginEntries(pluginKey, patch)
      this.revisions.set(pluginKey, revision)
    }
    const ownedWorkspaces = this.workspacesByPlugin.get(pluginKey) ?? new Set<string>()
    const sourceKey = `${pluginKey}\0${providerId}`
    if (items.length === 0) {
      const current = this.byWorkspace[workspaceId]
      if (!current || !(sourceKey in current)) {
        if (Object.keys(patch).length > 0) {
          this.emit(patch)
        }
        return 'ok'
      }
      const nextWorkspace = { ...current }
      delete nextWorkspace[sourceKey]
      const nextAll = { ...this.byWorkspace }
      if (Object.keys(nextWorkspace).length === 0) {
        delete nextAll[workspaceId]
        patch[workspaceId] = null
      } else {
        nextAll[workspaceId] = nextWorkspace
        patch[workspaceId] = nextWorkspace
      }
      this.byWorkspace = nextAll
      if (
        !Object.values(nextAll[workspaceId] ?? {}).some((entry) => entry.pluginKey === pluginKey)
      ) {
        ownedWorkspaces.delete(workspaceId)
      }
      this.syncOwnedSet(pluginKey, ownedWorkspaces)
      this.emit(patch)
      return 'ok'
    }
    if (
      !ownedWorkspaces.has(workspaceId) &&
      ownedWorkspaces.size >= PLUGIN_WORKSPACE_ITEM_WORKSPACES_LIMIT
    ) {
      if (Object.keys(patch).length > 0) {
        this.emit(patch)
      }
      return 'workspace_limit'
    }
    ownedWorkspaces.add(workspaceId)
    this.workspacesByPlugin.set(pluginKey, ownedWorkspaces)
    const nextWorkspace = {
      ...this.byWorkspace[workspaceId],
      [sourceKey]: { pluginKey, providerId, items: [...items] }
    }
    this.byWorkspace = { ...this.byWorkspace, [workspaceId]: nextWorkspace }
    patch[workspaceId] = nextWorkspace
    this.emit(patch)
    return 'ok'
  }

  prune(revisionOf: (pluginKey: string) => string | null): void {
    const stale = [...this.revisions].filter(([key, revision]) => revisionOf(key) !== revision)
    if (stale.length === 0) {
      return
    }
    const patch: MutablePatch = {}
    for (const [key] of stale) {
      this.revisions.delete(key)
      this.dropPluginEntries(key, patch)
    }
    if (Object.keys(patch).length > 0) {
      this.emit(patch)
    }
  }

  snapshot(): PluginWorkspaceItemsSnapshot {
    return this.byWorkspace
  }

  onChanged(listener: (patch: PluginWorkspaceItemsPatch) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private dropPluginEntries(pluginKey: string, patch: MutablePatch): void {
    const owned = this.workspacesByPlugin.get(pluginKey)
    this.workspacesByPlugin.delete(pluginKey)
    if (!owned || owned.size === 0) {
      return
    }
    const nextAll = { ...this.byWorkspace }
    let changed = false
    for (const workspaceId of owned) {
      const current = nextAll[workspaceId]
      if (!current) {
        continue
      }
      const remaining = Object.fromEntries(
        Object.entries(current).filter(([, entry]) => entry.pluginKey !== pluginKey)
      )
      if (Object.keys(remaining).length === Object.keys(current).length) {
        continue
      }
      changed = true
      if (Object.keys(remaining).length === 0) {
        delete nextAll[workspaceId]
        patch[workspaceId] = null
      } else {
        nextAll[workspaceId] = remaining
        patch[workspaceId] = remaining
      }
    }
    if (changed) {
      this.byWorkspace = nextAll
    }
  }

  private syncOwnedSet(pluginKey: string, owned: Set<string>): void {
    if (owned.size === 0) {
      this.workspacesByPlugin.delete(pluginKey)
    } else {
      this.workspacesByPlugin.set(pluginKey, owned)
    }
  }

  private emit(patch: PluginWorkspaceItemsPatch): void {
    for (const listener of this.listeners) {
      listener(patch)
    }
  }
}
