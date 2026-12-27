import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../shared/workspace/identity/workspace-scope'
import { leafIdsOf } from '../../../shared/workspace-layout/commands/workspace-layout-command-steps'
import { recordLayoutFallback } from '../../../shared/workspace-layout/layout-fallback-counters'
import { loadWorkspaceLayoutWithoutReport } from '../../../shared/workspace-layout/persistence/workspace-layout-load'
import {
  loadTiedSlice,
  tieWorkspaces
} from '../../../shared/workspace-layout/persistence/workspace-layout-load-ties'
import { nameBasedLoadContext } from '../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type { DesktopLayoutView } from '../../../shared/workspace-layout/persistence/workspace-layout-beside'
import type { WindowViewRecord } from '../../../shared/workspace-layout/persistence/window-view-record'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { keepStoredUnsavedText } from './window-view-protected-entry-merge'

type GroupView = DesktopLayoutView['groups'][string][string]
type PaneView = DesktopLayoutView['panes'][string]

function withWorkspaceEntry<T>(
  map: Record<string, Record<string, T>>,
  key: string,
  entry: Record<string, T>
): Record<string, Record<string, T>> {
  const next = { ...map }
  Object.defineProperty(next, key, {
    value: entry,
    enumerable: true,
    configurable: true,
    writable: true
  })
  return next
}

function preserveUnhydratedMapEntries<T>(
  current: Record<string, T> | undefined,
  sent: Record<string, T> | undefined,
  keys?: readonly string[],
  mergePresent?: (storedValue: T, sentValue: T) => T
): Record<string, T> | undefined {
  if (!sent || !current) {
    return sent
  }
  let out: Record<string, T> | null = null
  for (const key of keys ?? Object.keys(current)) {
    if (!Object.hasOwn(current, key)) {
      continue
    }
    if (!Object.hasOwn(sent, key)) {
      out ??= { ...sent }
      Object.defineProperty(out, key, {
        value: current[key]!,
        enumerable: true,
        configurable: true,
        writable: true
      })
    } else if (mergePresent) {
      const merged = mergePresent(current[key]!, sent[key]!)
      if (merged !== sent[key]) {
        out ??= { ...sent }
        Object.defineProperty(out, key, {
          value: merged,
          enumerable: true,
          configurable: true,
          writable: true
        })
      }
    }
  }
  return out ?? sent
}

function mergeGroupView(stored: GroupView, sent: GroupView): GroupView {
  const activeTabId = sent.activeTabId ?? stored.activeTabId
  const recentTabIds =
    sent.recentTabIds && sent.recentTabIds.length > 0 ? sent.recentTabIds : stored.recentTabIds
  if (activeTabId === sent.activeTabId && recentTabIds === sent.recentTabIds) {
    return sent
  }
  return {
    activeTabId,
    ...(recentTabIds ? { recentTabIds } : {})
  }
}

function mergePaneView(stored: PaneView, sent: PaneView): PaneView {
  const activeLeafId = sent.activeLeafId ?? stored.activeLeafId
  const expandedLeafId = sent.expandedLeafId ?? stored.expandedLeafId
  if (activeLeafId === sent.activeLeafId && expandedLeafId === sent.expandedLeafId) {
    return sent
  }
  return { activeLeafId, expandedLeafId }
}

/**
 * Fill in stored view/facts entries omitted by a window for workspaces it never hydrated, so
 * saves after a barrier release or timeout cannot wipe scrollback, drafts, browser tabs, or
 * group/pane view metadata.
 */
export function preserveUnhydratedWorkspaceViews(
  stored: WorkspaceSessionState,
  record: WindowViewRecord | undefined,
  hostId: string | null | undefined,
  canDropStoredWorkspace: ((workspace: WorkspaceIdentity) => boolean) | undefined
): WindowViewRecord | undefined {
  if (!record || !canDropStoredWorkspace || record.workspaces.length === 0) {
    return record
  }
  const partition = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
  const unhydratedKeys = record.workspaces.filter(
    (key) =>
      !canDropStoredWorkspace(
        workspaceIdentityOf(partition, normalizeWorkspaceSessionKeyToWorkspaceId(key))
      )
  )
  if (unhydratedKeys.length === 0) {
    return record
  }
  const hasAnyMap = Boolean(
    record.scrollback ||
    record.editorDrafts ||
    record.browserTabs ||
    record.groups ||
    record.lastFocusedAt ||
    record.panes ||
    record.tabLabels
  )
  if (!hasAnyMap) {
    return record
  }
  const ctx = nameBasedLoadContext()
  const tied = tieWorkspaces([stored], unhydratedKeys, [], partition)
  const sliced = tied ? loadTiedSlice(partition, stored, tied, ctx, { forRead: true }) : null
  if (!sliced) {
    recordLayoutFallback('window_view_fence.split_whole_load')
  }
  const main = sliced?.loaded ?? loadWorkspaceLayoutWithoutReport(partition, stored, ctx)
  const { desktopView: view, facts } = main

  let next = record
  const mergePerWs = <T>(
    sentByWs: Record<string, Record<string, T>> | undefined,
    currentByWs: Record<string, Record<string, T>>,
    key: string,
    mergePresent?: (storedValue: T, sentValue: T) => T
  ): Record<string, Record<string, T>> | undefined => {
    if (!sentByWs || !currentByWs[key]) {
      return sentByWs
    }
    const mergedEntry = preserveUnhydratedMapEntries(
      currentByWs[key],
      sentByWs[key] ?? {},
      undefined,
      mergePresent
    )
    return mergedEntry === sentByWs[key]
      ? sentByWs
      : withWorkspaceEntry(sentByWs, key, mergedEntry!)
  }

  const allLeaves: string[] = []
  const allRows: string[] = []
  for (const key of unhydratedKeys) {
    const workspace = main.layout.workspaces[key]
    if (!workspace) {
      continue
    }
    for (const tab of workspace.tabs) {
      if (tab.kind === 'terminal') {
        allRows.push(tab.entityId)
        allLeaves.push(...leafIdsOf(tab))
      }
    }
    const groups = mergePerWs(next.groups, view.groups, key, mergeGroupView)
    const lastFocusedAt = mergePerWs(next.lastFocusedAt, view.lastFocusedAt, key)
    const editorDrafts = mergePerWs(
      next.editorDrafts,
      view.editorDrafts,
      key,
      keepStoredUnsavedText
    )
    const tabLabels = mergePerWs(next.tabLabels, facts.tabLabels, key)
    const browserTabs = mergePerWs(next.browserTabs, facts.browserTabs, key)
    if (
      groups !== next.groups ||
      lastFocusedAt !== next.lastFocusedAt ||
      editorDrafts !== next.editorDrafts ||
      tabLabels !== next.tabLabels ||
      browserTabs !== next.browserTabs
    ) {
      next = {
        ...next,
        ...(groups ? { groups } : {}),
        ...(lastFocusedAt ? { lastFocusedAt } : {}),
        ...(editorDrafts ? { editorDrafts } : {}),
        ...(tabLabels ? { tabLabels } : {}),
        ...(browserTabs ? { browserTabs } : {})
      }
    }
  }
  const scrollback = preserveUnhydratedMapEntries(facts.scrollback, next.scrollback, allLeaves)
  const panes = preserveUnhydratedMapEntries(view.panes, next.panes, allRows, mergePaneView)
  if (scrollback !== next.scrollback || panes !== next.panes) {
    next = {
      ...next,
      ...(scrollback ? { scrollback } : {}),
      ...(panes ? { panes } : {})
    }
  }
  return next
}
