import type { BrowserHistoryEntry } from '#shared/browser/workspaces/browser-workspace-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { MAX_BROWSER_HISTORY_ENTRIES } from '#shared/workspace-session/workspace-session-browser-history'
import {
  MAX_WORKSPACE_DOC_HISTORY_ENTRIES,
  type WorkspaceDocHistoryEntry
} from '#shared/workspace-session/workspace-doc-history'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '#shared/workspace-session/workspace-session-state-types'
import {
  createMarkdownFileOwnershipClassifier,
  mergeCloseIntentsByEnvironment,
  mergeMarkdownFrontmatterVisible
} from './window-view-close-intent-frontmatter-fence'
import type { CloseIntentProvenanceTracker } from './window-view-close-intent-provenance'
import { mergeProtectedEntriesSetValue } from './window-view-protected-entry-merge'
import { mergeOwnedRecord, type WorkspaceOwnerLookup } from './window-view-record-fence'
import { SECONDARY_PRESERVED_GLOBAL_FIELDS } from '#shared/window-ownership/secondary-window-global-fields'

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

function mergeHistoryByKey<
  T extends { readonly title: string; readonly lastVisitedAt: number; readonly visitCount: number }
>(
  stored: readonly T[] | undefined,
  incoming: readonly T[] | undefined,
  keyOf: (entry: T) => string,
  maxEntries: number
): T[] | undefined {
  if (!stored?.length && !incoming?.length) {
    return incoming ? [...incoming] : stored ? [...stored] : undefined
  }
  const byKey = new Map<string, T>()
  for (const entry of stored ?? []) {
    byKey.set(keyOf(entry), entry)
  }
  for (const entry of incoming ?? []) {
    const key = keyOf(entry)
    const prev = byKey.get(key)
    byKey.set(
      key,
      prev
        ? {
            ...entry,
            title: entry.lastVisitedAt >= prev.lastVisitedAt ? entry.title : prev.title,
            lastVisitedAt: Math.max(prev.lastVisitedAt, entry.lastVisitedAt),
            visitCount: Math.max(prev.visitCount, entry.visitCount)
          }
        : entry
    )
  }
  return [...byKey.values()].sort((a, b) => b.lastVisitedAt - a.lastVisitedAt).slice(0, maxEntries)
}

function mergeBrowserUrlHistory(
  stored: readonly BrowserHistoryEntry[] | undefined,
  incoming: readonly BrowserHistoryEntry[] | undefined
): BrowserHistoryEntry[] | undefined {
  return mergeHistoryByKey(stored, incoming, (e) => e.url, MAX_BROWSER_HISTORY_ENTRIES)
}

function mergeWorkspaceDocHistory(
  stored: readonly WorkspaceDocHistoryEntry[] | undefined,
  incoming: readonly WorkspaceDocHistoryEntry[] | undefined
): WorkspaceDocHistoryEntry[] | undefined {
  return mergeHistoryByKey(
    stored,
    incoming,
    (e) => JSON.stringify(e.docLocation),
    MAX_WORKSPACE_DOC_HISTORY_ENTRIES
  )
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

type RuntimeLayoutFieldMerge = {
  next: WorkspaceSessionPatch
  field: keyof WorkspaceSessionPatch
  storedMap: Readonly<Record<string, unknown>> | undefined
  incomingMap: Readonly<Record<string, unknown>> | undefined
  isOwned: (key: string) => boolean
  isPatch: boolean
  onForeignRejected?: () => void
  canDropStored?: (key: string) => boolean
}

function mergeRuntimeLayoutField({
  next,
  field,
  storedMap,
  incomingMap,
  isOwned,
  isPatch,
  onForeignRejected,
  canDropStored
}: RuntimeLayoutFieldMerge): void {
  if (isPatch) {
    if (incomingMap === undefined) {
      return
    }
  } else if (incomingMap === undefined && storedMap === undefined) {
    return
  }
  const merged = mergeOwnedRecord({
    stored: storedMap,
    incoming: incomingMap ?? {},
    isOwned,
    onForeignRejected,
    omitIfUnchangedPatch: isPatch,
    canDropStored,
    mergeProtectedValue: canDropStored
      ? (storedValue, incomingValue) =>
          mergeProtectedEntriesSetValue(field, storedValue, incomingValue)
      : undefined
  })
  if (merged === undefined) {
    Reflect.deleteProperty(next, field)
  } else {
    Object.assign(next, { [field]: merged })
  }
}

/**
 * Merge shared multi-window fields (history, frontmatter, shutdown worktrees, close intents, and
 * workspace-keyed layout maps across all partitions) for every sender while secondary claims exist.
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
  readonly canDropWorkspace?: (key: string) => boolean
  readonly canDropTab?: (tabId: string) => boolean
  readonly canDropOwnerOf?: WorkspaceOwnerLookup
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
    canDropWorkspace,
    canDropTab,
    canDropOwnerOf,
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
    const canDropFile = canDropOwnerOf
      ? (() => {
          const classifyDroppable = createMarkdownFileOwnershipClassifier(
            stored,
            incoming,
            canDropOwnerOf,
            senderWindowKey,
            partition
          )
          return (fileId: string) => classifyDroppable(fileId) === 'owned'
        })()
      : undefined
    Object.assign(next, {
      markdownFrontmatterVisible: mergeMarkdownFrontmatterVisible(
        stored.markdownFrontmatterVisible,
        incoming.markdownFrontmatterVisible,
        classify,
        canDropFile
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
    next.clientHostedBrowserCloseIntentsByEnvironment = mergeCloseIntentsByEnvironment({
      stored: stored.clientHostedBrowserCloseIntentsByEnvironment,
      incoming: incoming.clientHostedBrowserCloseIntentsByEnvironment,
      ownerOf,
      senderWindowKey,
      field: 'clientHostedBrowserCloseIntentsByEnvironment',
      provenance: closeIntentProvenance
    })
  }
  if (
    has('pairedTerminalTabCloseIntentsByEnvironment') &&
    incoming.pairedTerminalTabCloseIntentsByEnvironment !== undefined
  ) {
    next.pairedTerminalTabCloseIntentsByEnvironment = mergeCloseIntentsByEnvironment({
      stored: stored.pairedTerminalTabCloseIntentsByEnvironment,
      incoming: incoming.pairedTerminalTabCloseIntentsByEnvironment,
      ownerOf,
      senderWindowKey,
      field: 'pairedTerminalTabCloseIntentsByEnvironment',
      provenance: closeIntentProvenance
    })
  }

  // Fence workspace-keyed layout maps on every partition so non-owning windows cannot write foreign tabs/groups.
  for (const field of RUNTIME_LAYOUT_WORKSPACE_FIELDS) {
    if (!has(field)) {
      continue
    }
    mergeRuntimeLayoutField({
      next,
      field,
      storedMap: stored[field],
      incomingMap: incoming[field],
      isOwned: ownsWorkspace,
      isPatch,
      onForeignRejected,
      canDropStored: canDropWorkspace
    })
  }
  if (has('terminalLayoutsByTabId')) {
    mergeRuntimeLayoutField({
      next,
      field: 'terminalLayoutsByTabId',
      storedMap: stored.terminalLayoutsByTabId,
      incomingMap: incoming.terminalLayoutsByTabId,
      isOwned: ownsTab,
      isPatch,
      onForeignRejected,
      canDropStored: canDropTab
    })
  }
}

/** Preserve runtime-owned global fields that a non-main window must never overwrite. */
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
