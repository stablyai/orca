import type { BrowserHistoryEntry } from '../../../shared/browser/workspaces/browser-workspace-types'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import {
  MAX_WORKSPACE_DOC_HISTORY_ENTRIES,
  type WorkspaceDocHistoryEntry
} from '../../../shared/workspace-session/workspace-doc-history'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'
import {
  createMarkdownFileOwnershipClassifier,
  mergeCloseIntentsByEnvironment,
  mergeMarkdownFrontmatterVisible
} from './window-view-close-intent-frontmatter-fence'
import type { CloseIntentProvenanceTracker } from './window-view-close-intent-provenance'
import { mergeOwnedRecord, type WorkspaceOwnerLookup } from './window-view-record-fence'

const MAX_BROWSER_URL_HISTORY_ENTRIES = 200

/**
 * Global / runtime-owned fields that a non-main window must never overwrite on a full save (F4).
 * On `session:set` / shutdown stage these are preserved from `stored`; on `session:patch` deleted.
 */
const SECONDARY_PRESERVED_GLOBAL_FIELDS: readonly (keyof WorkspaceSessionPatch)[] = [
  'activeConnectionIdsAtShutdown',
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

const RUNTIME_LAYOUT_WORKSPACE_FIELDS = [
  'tabsByWorktree',
  'openFilesByWorktree',
  'browserTabsByWorktree',
  'clientHostedBrowserPagesByWorktree',
  'unifiedTabs',
  'tabGroups',
  'tabGroupLayouts',
  'defaultTerminalTabsAppliedByWorktreeId',
  'tabListChangedAtByWorktree'
] as const

export const RUNTIME_LAYOUT_WORKSPACE_FIELD_SET: ReadonlySet<string> = new Set(
  RUNTIME_LAYOUT_WORKSPACE_FIELDS
)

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

function mergeRuntimeLayoutField<K extends keyof WorkspaceSessionPatch>(
  next: WorkspaceSessionPatch,
  field: K,
  storedMap: Readonly<Record<string, unknown>> | undefined,
  incomingMap: Readonly<Record<string, unknown>> | undefined,
  isOwned: (key: string) => boolean,
  isPatch: boolean,
  onForeignRejected?: () => void
): void {
  if (isPatch || !ORCA_LAYOUT_OWNER_IS_MAIN) {
    if (incomingMap === undefined) {
      return
    }
  } else if (incomingMap === undefined && storedMap === undefined) {
    return
  }
  const merged = mergeOwnedRecord(storedMap, incomingMap ?? {}, isOwned, onForeignRejected, isPatch)
  if (merged === undefined) {
    Reflect.deleteProperty(next, field)
  } else {
    Object.assign(next, { [field]: merged })
  }
}

/**
 * Merge shared multi-window fields (history, frontmatter, shutdown worktrees, close intents, and
 * workspace-keyed layout maps across all partitions) for every sender while secondary claims exist (R2).
 */
export function fenceSharedGlobalAndRuntimeFields(params: {
  readonly stored: WorkspaceSessionState
  readonly incoming: WorkspaceSessionPatch
  readonly next: WorkspaceSessionPatch
  readonly partition: ExecutionHostId
  readonly senderWindowKey: string
  readonly ownerOf: WorkspaceOwnerLookup
  readonly ownsWorkspace: (key: string) => boolean
  readonly ownsTab: (tabId: string) => boolean
  readonly isPatch: boolean
  readonly closeIntentProvenance?: CloseIntentProvenanceTracker
  readonly onForeignRejected?: () => void
}): void {
  const {
    stored,
    incoming,
    next,
    partition,
    senderWindowKey,
    ownerOf,
    ownsWorkspace,
    ownsTab,
    isPatch,
    closeIntentProvenance,
    onForeignRejected
  } = params
  const has = (key: keyof WorkspaceSessionPatch): boolean =>
    !isPatch || Object.hasOwn(incoming, key)

  if (has('markdownFrontmatterVisible') && incoming.markdownFrontmatterVisible !== undefined) {
    const classify = createMarkdownFileOwnershipClassifier(
      stored,
      incoming,
      ownerOf,
      senderWindowKey,
      partition
    )
    Object.assign(next, {
      markdownFrontmatterVisible: mergeMarkdownFrontmatterVisible(
        stored.markdownFrontmatterVisible,
        incoming.markdownFrontmatterVisible,
        classify
      )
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
  if (
    has('clientHostedBrowserCloseIntentsByEnvironment') &&
    incoming.clientHostedBrowserCloseIntentsByEnvironment !== undefined
  ) {
    Object.assign(next, {
      clientHostedBrowserCloseIntentsByEnvironment: mergeCloseIntentsByEnvironment(
        stored.clientHostedBrowserCloseIntentsByEnvironment,
        incoming.clientHostedBrowserCloseIntentsByEnvironment,
        ownerOf,
        senderWindowKey,
        'clientHostedBrowserCloseIntentsByEnvironment',
        closeIntentProvenance
      )
    })
  }
  if (
    has('pairedTerminalTabCloseIntentsByEnvironment') &&
    incoming.pairedTerminalTabCloseIntentsByEnvironment !== undefined
  ) {
    Object.assign(next, {
      pairedTerminalTabCloseIntentsByEnvironment: mergeCloseIntentsByEnvironment(
        stored.pairedTerminalTabCloseIntentsByEnvironment,
        incoming.pairedTerminalTabCloseIntentsByEnvironment,
        ownerOf,
        senderWindowKey,
        'pairedTerminalTabCloseIntentsByEnvironment',
        closeIntentProvenance
      )
    })
  }

  // Fence workspace-keyed layout maps on every partition so non-owning windows cannot write foreign tabs/groups.
  for (const field of RUNTIME_LAYOUT_WORKSPACE_FIELDS) {
    if (!has(field)) {
      continue
    }
    mergeRuntimeLayoutField(
      next,
      field,
      stored[field],
      incoming[field],
      ownsWorkspace,
      isPatch,
      onForeignRejected
    )
  }
  if (has('terminalLayoutsByTabId')) {
    mergeRuntimeLayoutField(
      next,
      'terminalLayoutsByTabId',
      stored.terminalLayoutsByTabId,
      incoming.terminalLayoutsByTabId,
      ownsTab,
      isPatch,
      onForeignRejected
    )
  }
}

/** Preserve runtime-owned global fields that a non-main window must never overwrite (F4). */
export function fenceSecondaryPreservedGlobalFields(params: {
  readonly stored: WorkspaceSessionState
  readonly next: WorkspaceSessionPatch
  readonly isPatch: boolean
}): void {
  const { stored, next, isPatch } = params
  for (const key of SECONDARY_PRESERVED_GLOBAL_FIELDS) {
    if (isPatch) {
      Reflect.deleteProperty(next, key)
    } else if (stored[key] !== undefined) {
      Object.assign(next, { [key]: stored[key] })
    } else {
      Reflect.deleteProperty(next, key)
    }
  }
}
