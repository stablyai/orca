import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import type {
  PluginWorkspaceItem,
  PluginWorkspaceItemEntry,
  PluginWorkspaceItemsPatch,
  PluginWorkspaceItemsSnapshot
} from '../../../../../shared/plugins/contributions/plugin-workspace-item-contribution'
import type { PluginDeclarativeTone } from '../../../../../shared/plugins/declarative/plugin-declarative-catalog'
import {
  ensurePluginPanelsLoaded,
  fromPlugin,
  installedPluginDisplayNames,
  isLivePlugin,
  usePluginPanelsStore,
  type ActivePluginCommand
} from '../catalog/plugin-contribution-catalog'

export type ActivePluginWorkspaceItem = {
  key: string
  workspaceId: string
  id: string
  pluginName: string
  text: string
  icon?: string
  badge?: string
  tone: PluginDeclarativeTone
  tooltip?: string
  command: ActivePluginCommand
  args?: PluginWorkspaceItem['args']
}

/** Mirrors main's snapshot of `workspace.setItems` entries, keyed by workspace id. */
export const usePluginWorkspaceItemsStore = create<{ byWorkspace: PluginWorkspaceItemsSnapshot }>(
  () => ({
    byWorkspace: {}
  })
)

let watching = false

function applyWorkspaceItemsPatch(
  current: PluginWorkspaceItemsSnapshot,
  patch: PluginWorkspaceItemsPatch
): PluginWorkspaceItemsSnapshot {
  const next = { ...current }
  for (const [workspaceId, entries] of Object.entries(patch)) {
    if (entries === null) {
      delete next[workspaceId]
    } else {
      next[workspaceId] = entries
    }
  }
  return next
}

function watchPluginWorkspaceItems(): void {
  const plugins = window.api?.plugins
  if (watching || !plugins?.workspaceItemsState || !plugins.onWorkspaceItemsChanged) {
    return
  }
  watching = true
  let loading = true
  const pendingPatches: PluginWorkspaceItemsPatch[] = []
  plugins.onWorkspaceItemsChanged((patch) => {
    if (loading) {
      pendingPatches.push(patch)
      return
    }
    usePluginWorkspaceItemsStore.setState((state) => ({
      byWorkspace: applyWorkspaceItemsPatch(state.byWorkspace, patch)
    }))
  })
  void plugins
    .workspaceItemsState()
    .then((initial) => {
      loading = false
      const merged = pendingPatches.splice(0).reduce(applyWorkspaceItemsPatch, initial)
      usePluginWorkspaceItemsStore.setState({ byWorkspace: merged })
    })
    // Why ignored: older hosts do not publish workspace sidebar items.
    .catch(() => {
      loading = false
      const patches = pendingPatches.splice(0)
      if (patches.length > 0) {
        usePluginWorkspaceItemsStore.setState((state) => ({
          byWorkspace: patches.reduce(applyWorkspaceItemsPatch, state.byWorkspace)
        }))
      }
    })
}

export function collectWorktreePluginItems(
  plugins: readonly PluginHostListEntry[],
  byIdentity: Readonly<Record<string, PluginWorkspaceItemEntry>> | undefined,
  byRawId: Readonly<Record<string, PluginWorkspaceItemEntry>> | undefined,
  identityWorkspaceId: string | null,
  rawWorkspaceId: string
): ActivePluginWorkspaceItem[] {
  if (!byIdentity && !byRawId) {
    return []
  }
  const merged = new Map<string, { workspaceId: string; entry: PluginWorkspaceItemEntry }>()
  for (const [sourceKey, entry] of Object.entries(byRawId ?? {})) {
    merged.set(sourceKey, { workspaceId: rawWorkspaceId, entry })
  }
  if (identityWorkspaceId) {
    for (const [sourceKey, entry] of Object.entries(byIdentity ?? {})) {
      merged.set(sourceKey, { workspaceId: identityWorkspaceId, entry })
    }
  }
  const liveByKey = new Map(
    plugins.filter(isLivePlugin).map((plugin) => [plugin.pluginKey, plugin])
  )
  let pluginNames: ReadonlyMap<string, string> | undefined
  const out: ActivePluginWorkspaceItem[] = []
  for (const [sourceKey, { workspaceId, entry }] of merged) {
    const plugin = liveByKey.get(entry.pluginKey)
    const provider = plugin?.workspaceItems?.find((candidate) => candidate.id === entry.providerId)
    if (!plugin || !provider) {
      continue
    }
    const names = (pluginNames ??= installedPluginDisplayNames(plugins))
    const pluginName = names.get(plugin.pluginKey) ?? plugin.name
    for (const item of entry.items) {
      const command = plugin.commands.find((candidate) => candidate.id === item.command)
      if (!command) {
        continue
      }
      const icon = item.icon ?? provider.icon
      out.push({
        key: `${sourceKey}/${item.id}`,
        workspaceId,
        id: item.id,
        pluginName,
        text: item.text,
        ...(icon ? { icon } : {}),
        ...(item.badge ? { badge: item.badge } : {}),
        tone: item.tone ?? 'neutral',
        ...(item.tooltip ? { tooltip: item.tooltip } : {}),
        command: fromPlugin(plugin, command, names),
        ...(item.args ? { args: item.args } : {})
      })
    }
  }
  return out
}

export function usePluginWorkspaceItems(worktree: {
  id: string
  identity?: { key: string }
}): ActivePluginWorkspaceItem[] {
  const identityWorkspaceId = worktree.identity?.key ? `identity:${worktree.identity.key}` : null
  // Per-workspace selectors so updates to one workspace do not re-render every sidebar card.
  const byIdentity = usePluginWorkspaceItemsStore((state) =>
    identityWorkspaceId ? state.byWorkspace[identityWorkspaceId] : undefined
  )
  const byRawId = usePluginWorkspaceItemsStore((state) => state.byWorkspace[worktree.id])
  const hasEntries = byIdentity !== undefined || byRawId !== undefined
  const plugins = usePluginPanelsStore((state) => (hasEntries ? state.plugins : null))
  useEffect(() => {
    ensurePluginPanelsLoaded()
    watchPluginWorkspaceItems()
  }, [])
  return useMemo(
    () =>
      plugins
        ? collectWorktreePluginItems(plugins, byIdentity, byRawId, identityWorkspaceId, worktree.id)
        : [],
    [plugins, byIdentity, byRawId, identityWorkspaceId, worktree.id]
  )
}
