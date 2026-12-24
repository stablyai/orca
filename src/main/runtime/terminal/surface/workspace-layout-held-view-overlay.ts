// Held editor views, check-details owner-scope rewrites, held empty groups, and beside-map overlay patching.

import {
  executionHostOfPartition,
  type WorkspaceSessionPartitionId
} from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { checkRunDetailsOwnerScope } from '../../../../shared/source-control/checks/check-run-details-owner-scope'
import { omitStoredFields } from '../../../../shared/workspace-layout/persistence/stored-record-fields'
import { worktreeShareRef } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { loadEditorViews } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-workspace'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { placeHeldEmptyGroups } from '../../../../shared/workspace-layout/tab-groups/held-empty-groups'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type {
  LayoutTab,
  WorkspaceLayout
} from '../../../../shared/workspace-layout/workspace-layout-model'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { WorkspaceHeldLayout } from '../../../persistence/loading-store/workspace-sessions/held-layouts'
import type { PartitionLoad } from './workspace-layout-partition-reload'
import {
  omitRecordKeys,
  type OverlayWorkspaceOutcome
} from './workspace-layout-transient-tab-overlay'

export function applyEditorViewsAndEmptyGroups(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  wsKey: string,
  workspace: WorkspaceLayout,
  heldEntry: WorkspaceHeldLayout | undefined
): WorkspaceLayout {
  let next = workspace
  const editorViews = heldEntry?.views
    ? loadEditorViews(
        {
          context: { ...nameBasedLoadContext(), editorViewsOf: () => heldEntry.views },
          key: wsKey
        },
        next.tabs
      )
    : undefined
  if (editorViews) {
    const prefix = `${next.worktreeId}::check-details::`
    let storedTabById: Map<string, Tab> | null = null
    let rewrittenTabs: LayoutTab[] | null = null
    for (let i = 0; i < next.tabs.length; i++) {
      const tab = next.tabs[i]!
      const editorView = editorViews[tab.id]
      if (tab.kind !== 'check-details' || !editorView || !tab.entityId.startsWith(prefix)) {
        continue
      }
      if (!storedTabById) {
        storedTabById = new Map()
        for (const entry of session.unifiedTabs?.[wsKey] ?? []) {
          if (!storedTabById.has(entry.id)) {
            storedTabById.set(entry.id, entry)
          }
        }
      }
      const entry = storedTabById.get(tab.id)
      const scope = checkRunDetailsOwnerScope(
        entry?.executionHostId ?? executionHostOfPartition(hostId),
        editorView.file.runtimeEnvironmentId
      )
      if (scope) {
        const nextEntityId = `${next.worktreeId}::check-details@${scope}::${tab.entityId.slice(prefix.length)}`
        rewrittenTabs ??= [...next.tabs]
        rewrittenTabs[i] = { ...tab, entityId: nextEntityId }
        editorViews[tab.id] = {
          ...editorView,
          file: { ...editorView.file, filePath: nextEntityId }
        }
      }
    }
    next = {
      ...next,
      ...(rewrittenTabs ? { tabs: rewrittenTabs } : {}),
      editorViews
    }
  }
  if (heldEntry?.emptyGroups?.length) {
    next = placeHeldEmptyGroups(next, heldEntry.emptyGroups).workspace
  }
  return next
}

export function buildLoneEmptyGroupWorkspace(
  session: WorkspaceSessionState,
  baseLoad: PartitionLoad,
  wsKey: string,
  heldEntry: WorkspaceHeldLayout
): WorkspaceLayout {
  let workspace = placeHeldEmptyGroups(
    { worktreeId: wsKey, tabs: [], groups: [] },
    heldEntry.emptyGroups
  ).workspace
  const closed = session.closedTerminalTabTombstonesByTabId
  if (closed && Object.keys(closed).length > 0) {
    const claimedByBase = baseLoad.refs
      ? baseLoad.refs.byKey.keysFor(worktreeShareRef(wsKey)).size > 0
      : Object.values(baseLoad.loaded.layout.workspaces).some((ws) => ws.worktreeId === wsKey)
    if (!claimedByBase) {
      let closedTerminalTabs: WorkspaceLayout['closedTerminalTabs']
      for (const [tabId, record] of Object.entries(closed)) {
        if (record.worktreeId === wsKey) {
          closedTerminalTabs ??= {}
          Object.defineProperty(closedTerminalTabs, tabId, {
            value: omitStoredFields(record, ['worktreeId']),
            enumerable: true,
            configurable: true,
            writable: true
          })
        }
      }
      if (closedTerminalTabs) {
        workspace = { ...workspace, closedTerminalTabs }
      }
    }
  }
  return workspace
}

export type BesideOverlay = {
  groups?: LoadedWorkspaceLayoutRead['desktopView']['groups']
  panes?: LoadedWorkspaceLayoutRead['desktopView']['panes']
  lastFocusedAt?: LoadedWorkspaceLayoutRead['desktopView']['lastFocusedAt']
  tabLabels?: LoadedWorkspaceLayoutRead['facts']['tabLabels']
}

function patchedEntry<T>(
  base: Record<string, T>,
  patched: Record<string, T> | undefined,
  key: string,
  next: T | undefined
): Record<string, T> | undefined {
  if (next === base[key]) {
    return patched
  }
  const record = patched ?? { ...base }
  if (next) {
    record[key] = next
  } else {
    delete record[key]
  }
  return record
}

export function patchBesideOverlay(
  base: LoadedWorkspaceLayoutRead,
  key: string,
  { workspace, sliceLoaded, groupViews, removedTabIds }: OverlayWorkspaceOutcome,
  patched: BesideOverlay
): BesideOverlay {
  const { groups, panes, lastFocusedAt } = base.desktopView
  const { tabLabels } = base.facts
  const withoutRemoved = <T>(record: Record<string, T> | undefined) =>
    removedTabIds?.size ? omitRecordKeys(record, removedTabIds) : record
  let nextPanes = patched.panes
  if (sliceLoaded) {
    const affectedTerminalIds = new Set<string>()
    for (const tab of base.layout.workspaces[key]?.tabs ?? []) {
      if (tab.kind === 'terminal') {
        affectedTerminalIds.add(tab.entityId)
      }
    }
    for (const tab of workspace.tabs) {
      if (tab.kind === 'terminal') {
        affectedTerminalIds.add(tab.entityId)
      }
    }
    for (const terminalId of affectedTerminalIds) {
      nextPanes = patchedEntry(
        panes,
        nextPanes,
        terminalId,
        sliceLoaded.desktopView.panes[terminalId]
      )
    }
  }
  return {
    groups: patchedEntry(
      groups,
      patched.groups,
      key,
      sliceLoaded ? sliceLoaded.desktopView.groups[key] : (groupViews ?? groups[key])
    ),
    panes: nextPanes,
    lastFocusedAt: patchedEntry(
      lastFocusedAt,
      patched.lastFocusedAt,
      key,
      sliceLoaded ? sliceLoaded.desktopView.lastFocusedAt[key] : withoutRemoved(lastFocusedAt[key])
    ),
    tabLabels: patchedEntry(
      tabLabels,
      patched.tabLabels,
      key,
      sliceLoaded ? sliceLoaded.facts.tabLabels[key] : withoutRemoved(tabLabels[key])
    )
  }
}
