// Remote layout.subscribe handle projection: overlays attachable terminalHandles (or starting status when live binding is pending) without mutating canonical local layouts.

import {
  diffJsonValues,
  formatOracleMismatch,
  LayoutCacheOracleError
} from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import { projectLayoutGroups } from '../../../../shared/workspace-layout/client-views/workspace-layout-group-projection'
import { sameJson } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import type {
  PublishedPane,
  PublishedTab,
  PublishedWorkspaceLayout
} from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  diffPublishedLayouts,
  indexPublishedLayout,
  type IndexedLayoutRecords,
  type WorkspaceLayoutRecordChange
} from '../../../../shared/workspace-layout/published-layout/workspace-layout-records'

export type RemoteGroupIds = (key: string) => ReadonlySet<string> | undefined

export type RemotePaneHandleResolution =
  | { readonly kind: 'ready'; readonly handle: string }
  | { readonly kind: 'none' }

export type RemotePaneHandleResolver = (
  ptyId: string,
  paneKey: string
) => RemotePaneHandleResolution

function projectRemotePane(
  pane: PublishedPane,
  tabEntityId: string,
  resolve: RemotePaneHandleResolver
): PublishedPane {
  // Unbound panes and panes with an explicit start status must never expose a remote terminalHandle.
  // Never fabricate status: 'starting' here; start facts come from pane-start-statuses.ts so dead
  // persisted PTYs (e.g. after server reboot) stay startable instead of hanging on starting forever.
  if (!pane.ptyId || pane.status !== undefined) {
    return pane
  }
  const resolution = resolve(pane.ptyId, `${tabEntityId}:${pane.leafId}`)
  if (resolution.kind === 'ready') {
    return pane.terminalHandle === resolution.handle
      ? pane
      : { ...pane, terminalHandle: resolution.handle }
  }
  if (pane.terminalHandle === undefined) {
    return pane
  }
  const { terminalHandle: _drop, ...rest } = pane
  return rest
}

function projectRemoteTab(tab: PublishedTab, resolve: RemotePaneHandleResolver): PublishedTab {
  if (!tab.terminal) {
    return tab
  }
  let changed = false
  const panes = tab.terminal.panes.map((pane) => {
    const next = projectRemotePane(pane, tab.entityId, resolve)
    if (next !== pane) {
      changed = true
    }
    return next
  })
  return changed ? { ...tab, terminal: { ...tab.terminal, panes } } : tab
}

export function projectRemoteWorkspaceLayout(
  layout: PublishedWorkspaceLayout,
  resolve: RemotePaneHandleResolver,
  groupIds?: ReadonlySet<string>
): PublishedWorkspaceLayout {
  if (groupIds) {
    layout = projectLayoutGroups(layout, groupIds)
  }
  let changed = false
  const tabs = layout.tabs.map((tab) => {
    const next = projectRemoteTab(tab, resolve)
    if (next !== tab) {
      changed = true
    }
    return next
  })
  return changed ? { ...layout, tabs } : layout
}

type RemoteShownEntry = {
  groupIds?: ReadonlySet<string>
  layout: PublishedWorkspaceLayout
  records?: IndexedLayoutRecords | null
}

/** Cached remote-projected workspace layouts, updated incrementally for changed workspaces and dirty PTYs. */
export class RemoteShownLayouts {
  private readonly entries = new Map<string, RemoteShownEntry>()

  keys(): IterableIterator<string> {
    return this.entries.keys()
  }

  readEntries(): ReadonlyMap<string, { layout: PublishedWorkspaceLayout }> {
    return this.entries
  }

  snapshot(): { key: string; layout: PublishedWorkspaceLayout }[] {
    return [...this.entries].map(([key, { layout }]) => ({ key, layout }))
  }

  syncFromShown(
    shown: ReadonlyMap<string, { layout: PublishedWorkspaceLayout }>,
    resolve: RemotePaneHandleResolver,
    groupIds?: RemoteGroupIds
  ): void {
    this.entries.clear()
    for (const [key, { layout }] of shown) {
      const visibleGroups = groupIds?.(key)
      this.entries.set(key, {
        layout: projectRemoteWorkspaceLayout(layout, resolve, visibleGroups),
        groupIds: visibleGroups
      })
    }
  }

  applyChanges({
    removed,
    candidateKeys,
    getShownLayout,
    resolve,
    groupIds,
    onlyGroupChanges = false
  }: {
    removed: readonly string[]
    candidateKeys: Iterable<string>
    getShownLayout: (key: string) => PublishedWorkspaceLayout | undefined
    resolve: RemotePaneHandleResolver
    groupIds?: RemoteGroupIds
    onlyGroupChanges?: boolean
  }): WorkspaceLayoutRecordChange[] {
    const changes: WorkspaceLayoutRecordChange[] = []
    const updates = new Map<string, RemoteShownEntry | undefined>()
    for (const key of removed) {
      if (this.entries.has(key) && !updates.has(key)) {
        updates.set(key, undefined)
        changes.push({ key, change: 'removed' })
      }
    }
    const seen = new Set<string>()
    for (const key of candidateKeys) {
      if (seen.has(key)) {
        continue
      }
      seen.add(key)
      const previous = updates.has(key) ? updates.get(key) : this.entries.get(key)
      const canonical = getShownLayout(key)
      if (!canonical) {
        if (previous) {
          updates.set(key, undefined)
          changes.push({ key, change: 'removed' })
        }
        continue
      }
      const visibleGroups = groupIds?.(key)
      if (
        onlyGroupChanges &&
        (previous?.groupIds === visibleGroups ||
          (previous?.groupIds &&
            visibleGroups &&
            previous.groupIds.size === visibleGroups.size &&
            [...visibleGroups].every((id) => previous.groupIds!.has(id))))
      ) {
        continue
      }
      const nextLayout = projectRemoteWorkspaceLayout(canonical, resolve, visibleGroups)
      if (!previous) {
        updates.set(key, { layout: nextLayout, groupIds: visibleGroups })
        changes.push({ key, change: 'layout', layout: nextLayout })
        continue
      }
      if (previous.layout === nextLayout || sameJson(previous.layout, nextLayout)) {
        if (previous.groupIds !== visibleGroups) {
          updates.set(key, { ...previous, groupIds: visibleGroups })
        }
        continue
      }
      const prevRecords =
        previous.records === undefined
          ? (previous.records = indexPublishedLayout(previous.layout))
          : previous.records
      const nextRecords = indexPublishedLayout(nextLayout)
      const diff = diffPublishedLayouts(key, prevRecords, nextRecords, nextLayout)
      updates.set(key, { layout: nextLayout, records: nextRecords, groupIds: visibleGroups })
      if (diff) {
        changes.push(diff)
      }
    }
    for (const [key, entry] of updates) {
      if (entry) {
        this.entries.set(key, entry)
      } else {
        this.entries.delete(key)
      }
    }
    return changes
  }

  clear(): void {
    this.entries.clear()
  }
}

/** Full-recompute oracle (tree-shaken in production builds): fails if incremental remote projection drifts from canonical layouts + resolver. */
export function verifyRemoteShownAgainstFullRecompute(
  entries: ReadonlyMap<string, { layout: PublishedWorkspaceLayout }>,
  shown: ReadonlyMap<string, { layout: PublishedWorkspaceLayout }>,
  resolve: RemotePaneHandleResolver,
  phase: string,
  groupIds?: RemoteGroupIds
): void {
  const expected = Object.fromEntries(
    [...shown]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, { layout }]) => [
        key,
        projectRemoteWorkspaceLayout(layout, resolve, groupIds?.(key))
      ])
  )
  const actual = Object.fromEntries(
    [...entries].sort(([a], [b]) => a.localeCompare(b)).map(([key, { layout }]) => [key, layout])
  )
  const diffs = diffJsonValues('remoteShown', actual, expected)
  if (diffs.length > 0) {
    throw new LayoutCacheOracleError(
      formatOracleMismatch('main-remote-pane-handles-parity', `phase=${phase}`, diffs)
    )
  }
}
