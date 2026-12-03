import type { BrowserHistoryEntry } from '../../../shared/browser/workspaces/browser-workspace-types'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  MAX_WORKSPACE_DOC_HISTORY_ENTRIES,
  type WorkspaceDocHistoryEntry
} from '../../../shared/workspace-session/workspace-doc-history'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'
import { mergeOwnedRecord } from './window-view-record-fence'

const MAX_BROWSER_URL_HISTORY_ENTRIES = 200

/**
 * Global / runtime-owned fields that a non-main window must never overwrite on a full save (F4).
 * On `session:set` / shutdown stage these are preserved from `stored`; on `session:patch` deleted.
 */
const SECONDARY_PRESERVED_GLOBAL_FIELDS: readonly (keyof WorkspaceSessionPatch)[] = [
  'activeConnectionIdsAtShutdown',
  'clientHostedBrowserCloseIntentsByEnvironment',
  'pairedTerminalTabCloseIntentsByEnvironment',
  'remoteSessionIdsByTabId',
  'desktopRelayOwnerByTabId',
  'desktopRelayAdoptionVersion',
  'sleepingAgentSessionsByPaneKey',
  'terminalPtyIncarnationsByPaneKey',
  'terminalTopologyRevisionByRepoId',
  'terminalSurfaceTombstonesByPaneKey',
  'closedTerminalTabTombstonesByTabId',
  'closedTerminalPanesByPaneKey'
]

export const SECONDARY_PRESERVED_GLOBAL_FIELD_SET: ReadonlySet<string> = new Set(
  SECONDARY_PRESERVED_GLOBAL_FIELDS
)

export const RUNTIME_LAYOUT_WORKSPACE_FIELD_SET: ReadonlySet<string> = new Set([
  'tabsByWorktree',
  'openFilesByWorktree',
  'browserTabsByWorktree',
  'clientHostedBrowserPagesByWorktree',
  'unifiedTabs',
  'tabGroups',
  'tabGroupLayouts',
  'defaultTerminalTabsAppliedByWorktreeId'
])

function mergeBrowserUrlHistory(
  stored: readonly BrowserHistoryEntry[] | undefined,
  incoming: readonly BrowserHistoryEntry[] | undefined
): BrowserHistoryEntry[] | undefined {
  if (!stored?.length && !incoming?.length) {
    return incoming ? [...incoming] : stored ? [...stored] : undefined
  }
  const byUrl = new Map<string, BrowserHistoryEntry>()
  for (const entry of stored ?? []) {
    byUrl.set(entry.url, entry)
  }
  for (const entry of incoming ?? []) {
    const prev = byUrl.get(entry.url)
    if (!prev) {
      byUrl.set(entry.url, entry)
    } else {
      byUrl.set(entry.url, {
        url: entry.url,
        normalizedUrl: entry.normalizedUrl,
        title: entry.lastVisitedAt >= prev.lastVisitedAt ? entry.title : prev.title,
        lastVisitedAt: Math.max(prev.lastVisitedAt, entry.lastVisitedAt),
        visitCount: Math.max(prev.visitCount, entry.visitCount)
      })
    }
  }
  return [...byUrl.values()]
    .sort((a, b) => b.lastVisitedAt - a.lastVisitedAt)
    .slice(0, MAX_BROWSER_URL_HISTORY_ENTRIES)
}

function mergeWorkspaceDocHistory(
  stored: readonly WorkspaceDocHistoryEntry[] | undefined,
  incoming: readonly WorkspaceDocHistoryEntry[] | undefined
): WorkspaceDocHistoryEntry[] | undefined {
  if (!stored?.length && !incoming?.length) {
    return incoming ? [...incoming] : stored ? [...stored] : undefined
  }
  const byLocation = new Map<string, WorkspaceDocHistoryEntry>()
  for (const entry of stored ?? []) {
    byLocation.set(JSON.stringify(entry.docLocation), entry)
  }
  for (const entry of incoming ?? []) {
    const key = JSON.stringify(entry.docLocation)
    const prev = byLocation.get(key)
    if (!prev) {
      byLocation.set(key, entry)
    } else {
      byLocation.set(key, {
        docLocation: entry.docLocation,
        title: entry.lastVisitedAt >= prev.lastVisitedAt ? entry.title : prev.title,
        lastVisitedAt: Math.max(prev.lastVisitedAt, entry.lastVisitedAt),
        visitCount: Math.max(prev.visitCount, entry.visitCount)
      })
    }
  }
  return [...byLocation.values()]
    .sort((a, b) => b.lastVisitedAt - a.lastVisitedAt)
    .slice(0, MAX_WORKSPACE_DOC_HISTORY_ENTRIES)
}

function mergeActiveWorktreeIdsOnShutdown(
  stored: readonly string[] | undefined,
  incoming: readonly string[] | undefined,
  ownsWorkspace: (key: string) => boolean
): string[] | undefined {
  if (incoming === undefined) {
    return stored ? [...stored] : undefined
  }
  const merged = new Set<string>()
  for (const id of stored ?? []) {
    if (!ownsWorkspace(id)) {
      merged.add(id)
    }
  }
  for (const id of incoming) {
    if (ownsWorkspace(id)) {
      merged.add(id)
    }
  }
  return [...merged]
}

function mergeRuntimeLayoutField<K extends keyof WorkspaceSessionPatch, V>(
  next: WorkspaceSessionPatch,
  field: K,
  storedMap: Readonly<Record<string, V>> | undefined,
  incomingMap: Readonly<Record<string, V>> | undefined,
  isOwned: (key: string) => boolean
): void {
  if (incomingMap === undefined) {
    return
  }
  Object.assign(next, { [field]: mergeOwnedRecord(storedMap, incomingMap, isOwned) })
}

/**
 * Fence non-main global/history fields on full saves and patches, plus layout maps on paired-server
 * (`runtime:`) partitions where `windowViewSaveForMain` passes the save through unchanged (F4).
 */
export function fenceSecondaryGlobalAndRuntimeFields(params: {
  readonly stored: WorkspaceSessionState
  readonly incoming: WorkspaceSessionPatch
  readonly next: WorkspaceSessionPatch
  readonly partition: ExecutionHostId
  readonly ownsWorkspace: (key: string) => boolean
  readonly ownsTab: (tabId: string) => boolean
  readonly isPatch: boolean
}): void {
  const { stored, incoming, next, partition, ownsWorkspace, ownsTab, isPatch } = params
  const has = (key: keyof WorkspaceSessionPatch): boolean =>
    !isPatch || Object.hasOwn(incoming, key)

  if (has('markdownFrontmatterVisible') && incoming.markdownFrontmatterVisible !== undefined) {
    Object.assign(next, {
      markdownFrontmatterVisible: {
        ...stored.markdownFrontmatterVisible,
        ...incoming.markdownFrontmatterVisible
      }
    })
  }
  if (has('browserUrlHistory') && incoming.browserUrlHistory !== undefined) {
    Object.assign(next, {
      browserUrlHistory: mergeBrowserUrlHistory(
        stored.browserUrlHistory,
        incoming.browserUrlHistory
      )
    })
  }
  if (has('workspaceDocHistory') && incoming.workspaceDocHistory !== undefined) {
    Object.assign(next, {
      workspaceDocHistory: mergeWorkspaceDocHistory(
        stored.workspaceDocHistory,
        incoming.workspaceDocHistory
      )
    })
  }
  if (has('activeWorktreeIdsOnShutdown') && incoming.activeWorktreeIdsOnShutdown !== undefined) {
    Object.assign(next, {
      activeWorktreeIdsOnShutdown: mergeActiveWorktreeIdsOnShutdown(
        stored.activeWorktreeIdsOnShutdown,
        incoming.activeWorktreeIdsOnShutdown,
        ownsWorkspace
      )
    })
  }
  for (const key of SECONDARY_PRESERVED_GLOBAL_FIELDS) {
    if (isPatch) {
      Reflect.deleteProperty(next, key)
    } else if (stored[key] !== undefined) {
      Object.assign(next, { [key]: stored[key] })
    } else {
      Reflect.deleteProperty(next, key)
    }
  }

  // Paired-server (`runtime:`) partitions pass layout fields through windowViewSaveForMain (F4).
  if (parseExecutionHostId(partition)?.kind === 'runtime') {
    mergeRuntimeLayoutField(
      next,
      'tabsByWorktree',
      stored.tabsByWorktree,
      incoming.tabsByWorktree,
      ownsWorkspace
    )
    mergeRuntimeLayoutField(
      next,
      'openFilesByWorktree',
      stored.openFilesByWorktree,
      incoming.openFilesByWorktree,
      ownsWorkspace
    )
    mergeRuntimeLayoutField(
      next,
      'browserTabsByWorktree',
      stored.browserTabsByWorktree,
      incoming.browserTabsByWorktree,
      ownsWorkspace
    )
    mergeRuntimeLayoutField(
      next,
      'clientHostedBrowserPagesByWorktree',
      stored.clientHostedBrowserPagesByWorktree,
      incoming.clientHostedBrowserPagesByWorktree,
      ownsWorkspace
    )
    mergeRuntimeLayoutField(
      next,
      'unifiedTabs',
      stored.unifiedTabs,
      incoming.unifiedTabs,
      ownsWorkspace
    )
    mergeRuntimeLayoutField(next, 'tabGroups', stored.tabGroups, incoming.tabGroups, ownsWorkspace)
    mergeRuntimeLayoutField(
      next,
      'tabGroupLayouts',
      stored.tabGroupLayouts,
      incoming.tabGroupLayouts,
      ownsWorkspace
    )
    mergeRuntimeLayoutField(
      next,
      'defaultTerminalTabsAppliedByWorktreeId',
      stored.defaultTerminalTabsAppliedByWorktreeId,
      incoming.defaultTerminalTabsAppliedByWorktreeId,
      ownsWorkspace
    )
    mergeRuntimeLayoutField(
      next,
      'terminalLayoutsByTabId',
      stored.terminalLayoutsByTabId,
      incoming.terminalLayoutsByTabId,
      ownsTab
    )
  }
}
