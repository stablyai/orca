// Remote layout.subscribe handle projection: overlays attachable terminalHandles (or starting status when live binding is pending) without mutating canonical local layouts.

import {
  foldPoppedOutGroups,
  type PoppedOutGroupFold
} from '../../../../shared/workspace-layout/client-views/fold-popped-out-groups'
import {
  diffJsonValues,
  formatOracleMismatch,
  LayoutCacheOracleError
} from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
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

export type RemotePaneHandleResolution =
  | { readonly kind: 'ready'; readonly handle: string }
  | { readonly kind: 'none' }

export type RemotePaneHandleResolver = (
  ptyId: string,
  paneKey: string
) => RemotePaneHandleResolution

export type RemotePoppedOutFoldsLookup = (key: string) => readonly PoppedOutGroupFold[]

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
  folds?: readonly PoppedOutGroupFold[]
): PublishedWorkspaceLayout {
  const base = folds?.length ? foldPoppedOutGroups(layout, folds) : layout
  let changed = false
  const tabs = base.tabs.map((tab) => {
    const next = projectRemoteTab(tab, resolve)
    if (next !== tab) {
      changed = true
    }
    return next
  })
  return changed ? { ...base, tabs } : base
}

type RemoteShownEntry = {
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
    poppedOutFolds?: RemotePoppedOutFoldsLookup
  ): void {
    this.entries.clear()
    for (const [key, { layout }] of shown) {
      this.entries.set(key, {
        layout: projectRemoteWorkspaceLayout(layout, resolve, poppedOutFolds?.(key))
      })
    }
  }

  applyChanges({
    removed,
    candidateKeys,
    getShownLayout,
    resolve,
    poppedOutFolds
  }: {
    removed: readonly string[]
    candidateKeys: Iterable<string>
    getShownLayout: (key: string) => PublishedWorkspaceLayout | undefined
    resolve: RemotePaneHandleResolver
    poppedOutFolds?: RemotePoppedOutFoldsLookup
  }): WorkspaceLayoutRecordChange[] {
    const changes: WorkspaceLayoutRecordChange[] = []
    for (const key of removed) {
      if (this.entries.delete(key)) {
        changes.push({ key, change: 'removed' })
      }
    }
    const seen = new Set<string>()
    for (const key of candidateKeys) {
      if (seen.has(key)) {
        continue
      }
      seen.add(key)
      const canonical = getShownLayout(key)
      if (!canonical) {
        if (this.entries.delete(key)) {
          changes.push({ key, change: 'removed' })
        }
        continue
      }
      const nextLayout = projectRemoteWorkspaceLayout(canonical, resolve, poppedOutFolds?.(key))
      const previous = this.entries.get(key)
      if (!previous) {
        this.entries.set(key, { layout: nextLayout })
        changes.push({ key, change: 'layout', layout: nextLayout })
        continue
      }
      if (previous.layout === nextLayout || sameJson(previous.layout, nextLayout)) {
        continue
      }
      const prevRecords =
        previous.records === undefined
          ? (previous.records = indexPublishedLayout(previous.layout))
          : previous.records
      const nextRecords = indexPublishedLayout(nextLayout)
      const diff = diffPublishedLayouts(key, prevRecords, nextRecords, nextLayout)
      this.entries.set(key, { layout: nextLayout, records: nextRecords })
      if (diff) {
        changes.push(diff)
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
  poppedOutFolds?: RemotePoppedOutFoldsLookup
): void {
  const expected = Object.fromEntries(
    [...shown]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, { layout }]) => [
        key,
        projectRemoteWorkspaceLayout(layout, resolve, poppedOutFolds?.(key))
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
