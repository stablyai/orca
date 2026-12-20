// Multi-window stream hydration and store-watch helpers for WorkspaceLayoutStream and WorkspaceLayoutProjection.

import { savedWorkspaceRoutingCatalog } from '../../../persistence/profile-save-domains'
import { onOrcadMigrationJournalChanged } from '../../../persistence/migrating-orcad-catalog/cutover-journals/orcad-migration-cutover-journal'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type {
  BrowserTabLiveState,
  EditorDraft
} from '../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { publishEditorDrafts } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type {
  PersistedBrowserPage,
  WorkspaceSessionState
} from '../../../../shared/workspace-session/workspace-session-state-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  browserTabsFromPartitionLoad,
  editorDraftsFromPartitionLoad
} from './deferred-partition-merge'
import { diffJsonValues } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import {
  failMainLayoutCacheOracle,
  isMainLayoutCacheOracleEnabled
} from './layout-cache-oracle-gate'
import type { ProjectedPartition } from './projected-layout-partition'
import { workspaceFromPartitionLoad } from './workspace-layout-partition-reload'

export function recordPendingRouteKeys(
  pending: Map<WorkspaceSessionPartitionId, Set<string> | 'whole'>,
  hostId: WorkspaceSessionPartitionId,
  keys: readonly string[] | 'whole'
): void {
  const existing = pending.get(hostId)
  if (keys === 'whole' || existing === 'whole') {
    pending.set(hostId, 'whole')
    return
  }
  const target = existing ?? new Set<string>()
  keys.forEach((key) => target.add(key))
  pending.set(hostId, target)
}

export type WorkspaceBrowserHydration = {
  readonly browserTabStates?: Record<string, BrowserTabLiveState>
  readonly browserPagesByWorkspace?: Record<string, PersistedBrowserPage[]>
}

export function readPartitionBrowserHydration(
  loaded: LoadedWorkspaceLayoutRead | null | undefined,
  key: string,
  session?: WorkspaceSessionState | null
): WorkspaceBrowserHydration | undefined {
  const tabs = loaded?.layout.workspaces[key]?.browserTabs
  if (!loaded || !tabs || tabs.length === 0) {
    return undefined
  }
  return buildBrowserHydration(tabs, loaded.facts.browserTabs[key], session)
}

function buildBrowserHydration(
  tabs: readonly { id: string }[],
  storedTabs: Record<string, BrowserTabLiveState> | undefined,
  session?: WorkspaceSessionState | null
): WorkspaceBrowserHydration | undefined {
  const storedPages = session?.browserPagesByWorkspace
  let browserTabStates: Record<string, BrowserTabLiveState> | undefined
  let browserPagesByWorkspace: Record<string, PersistedBrowserPage[]> | undefined
  for (const tab of tabs) {
    const tabState = storedTabs?.[tab.id]
    if (tabState) {
      browserTabStates ??= {}
      browserTabStates[tab.id] = tabState
    }
    const pages = storedPages?.[tab.id]
    if (pages && pages.length > 0) {
      browserPagesByWorkspace ??= {}
      browserPagesByWorkspace[tab.id] = pages
    }
  }
  if (!browserTabStates && !browserPagesByWorkspace) {
    return undefined
  }
  return {
    ...(browserTabStates ? { browserTabStates } : {}),
    ...(browserPagesByWorkspace ? { browserPagesByWorkspace } : {})
  }
}

function readPartitionWorkspaceAndBase(partition: ProjectedPartition | undefined, key: string) {
  if (!partition) {
    return null
  }
  const ready = partition.cachedLoaded() ?? partition.overlay?.fallbackLoaded
  if (ready) {
    return { ready }
  }
  const baseLoad = partition.baseLoad
  if (!baseLoad) {
    return null
  }
  const baseWorkspace = workspaceFromPartitionLoad(baseLoad, key)
  const workspace = partition.overlay
    ? (partition.overlay.overlayWorkspace(key, baseWorkspace) ?? baseWorkspace)
    : baseWorkspace
  return { baseLoad, workspace }
}

/** Read single-workspace browser hydration without forcing full-partition map materialization. */
export function readProjectedPartitionBrowserHydration(
  partition: ProjectedPartition | undefined,
  key: string,
  session?: WorkspaceSessionState | null
): WorkspaceBrowserHydration | undefined {
  const resolved = readPartitionWorkspaceAndBase(partition, key)
  if (!resolved) {
    return undefined
  }
  if (resolved.ready) {
    return readPartitionBrowserHydration(resolved.ready, key, session)
  }
  const tabs = resolved.workspace?.browserTabs
  const result =
    tabs && tabs.length > 0
      ? buildBrowserHydration(tabs, browserTabsFromPartitionLoad(resolved.baseLoad, key), session)
      : undefined
  if (
    (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
    isMainLayoutCacheOracleEnabled()
  ) {
    const diffs = diffJsonValues(
      'browserHydration',
      result,
      readPartitionBrowserHydration(partition!.loaded, key, session)
    )
    if (diffs.length > 0) {
      failMainLayoutCacheOracle('main-browser-hydration-parity', `key=${key}`, diffs)
    }
  }
  return result
}

export type StreamBrowserHydrationSource = {
  readonly projection: {
    loaded: (
      hostId: WorkspaceSessionPartitionId,
      cached: boolean
    ) => LoadedWorkspaceLayoutRead | null
    browserHydrationOf?: (key: string) => WorkspaceBrowserHydration | undefined
  }
  readonly store: () => Pick<RuntimeStore, 'getWorkspaceSession'> | null
}

export function createStreamBrowserHydrationReader(
  source: StreamBrowserHydrationSource | undefined,
  homeHostId: (key: string) => WorkspaceSessionPartitionId | null
): ((key: string) => WorkspaceBrowserHydration | undefined) | undefined {
  if (!source) {
    return undefined
  }
  if (source.projection.browserHydrationOf) {
    return (key) => source.projection.browserHydrationOf!(key)
  }
  return (key) => {
    let home: WorkspaceSessionPartitionId | null = null
    try {
      home = homeHostId(key)
    } catch {
      return undefined
    }
    if (!home) {
      return undefined
    }
    return readPartitionBrowserHydration(
      source.projection.loaded(home, true),
      key,
      source.store()?.getWorkspaceSession?.(home)
    )
  }
}

export function readPartitionEditorDrafts(
  partition: ProjectedPartition | undefined,
  key: string
): Record<string, EditorDraft> | undefined {
  // Read single-workspace files and drafts without forcing full-partition map materialization.
  const resolved = readPartitionWorkspaceAndBase(partition, key)
  const workspace = resolved?.ready ? resolved.ready.layout.workspaces[key] : resolved?.workspace
  if (!resolved || !workspace) {
    return undefined
  }
  const drafts = resolved.ready
    ? resolved.ready.desktopView.editorDrafts[key]
    : editorDraftsFromPartitionLoad(resolved.baseLoad, key)
  return publishEditorDrafts(workspace.editorFiles, drafts)
}

export function addDirtyPartition(
  dirty: Set<WorkspaceSessionPartitionId> | 'all' | null,
  hostId: WorkspaceSessionPartitionId | null
): Set<WorkspaceSessionPartitionId> | 'all' {
  if (hostId === null || dirty === 'all') {
    return 'all'
  }
  return new Set([...(dirty ?? []), hostId])
}

export function watchWorkspaceLayoutStore(
  store: Pick<
    RuntimeStore,
    'onWorkspaceSessionWritten' | 'onWorkspaceSessionOperationEnded' | 'onStateWritten'
  > | null,
  callbacks: {
    onWritten: (
      hostId: WorkspaceSessionPartitionId | null,
      workspaces?: ReadonlySet<string>,
      refs?: ReadonlySet<string>
    ) => void
    onOperationEnded: () => void
    onCatalogWritten: () => void
    onRetainedSourceVisibilityChanged?: () => void
  }
): { stop: (() => void) | null; hasStateWatcher: boolean } {
  const stopWrites = store?.onWorkspaceSessionWritten?.(callbacks.onWritten)
  // Publish once the writes' task finishes.
  const stopOperations = store?.onWorkspaceSessionOperationEnded?.(callbacks.onOperationEnded)
  const stopState = store?.onStateWritten?.((domains, options) => {
    if (savedWorkspaceRoutingCatalog(domains, options)) {
      callbacks.onCatalogWritten()
    }
    if (!domains || domains.includes('sshTargets')) {
      callbacks.onRetainedSourceVisibilityChanged?.()
    }
  })
  const stopJournal = callbacks.onRetainedSourceVisibilityChanged
    ? onOrcadMigrationJournalChanged(() => callbacks.onRetainedSourceVisibilityChanged?.())
    : undefined
  const stops = [stopWrites, stopOperations, stopState, stopJournal].filter(Boolean)
  return {
    stop: stops.length > 0 ? () => stops.forEach((fn) => fn?.()) : null,
    hasStateWatcher: stopState !== undefined
  }
}

export function notifyStreamListeners<T, Extra = undefined>(
  listeners: Iterable<(event: T, extra?: Extra) => void>,
  event: T,
  what: string,
  logFailure: (what: string, error: unknown) => void,
  extra?: Extra
): void {
  for (const listener of listeners) {
    try {
      listener(event, extra)
    } catch (error) {
      logFailure(what, error)
    }
  }
}

export function createStreamFailureLogger(): (what: string, error: unknown) => void {
  let logged = false
  return (what, error) => {
    if (!logged) {
      logged = true
      console.warn(`[workspace-layout] layout stream ${what} failed:`, error)
    }
  }
}

export type LayoutReplyFrameSeqCandidate = {
  readonly frameSeq?: unknown
}

const upstreamReplyFrameSeqs = new WeakMap<LayoutReplyFrameSeqCandidate, number>()

/** Mark a paired-server layout.apply reply so desktop main's replyAfterCommit preserves its upstream server frameSeq (M1) without affecting nested local answerLayoutWrite replies. */
export function tagUpstreamReplyFrameSeq<T extends { frameSeq?: number }>(reply: T): T {
  if (typeof reply.frameSeq === 'number' && Number.isFinite(reply.frameSeq)) {
    upstreamReplyFrameSeqs.set(reply, reply.frameSeq)
  }
  return reply
}

export function resolveReplyFrameSeq(
  result: LayoutReplyFrameSeqCandidate,
  windowSeq: number | undefined,
  fallbackSeq: number
): number {
  const upstreamSeq = upstreamReplyFrameSeqs.get(result)
  if (upstreamSeq !== undefined) {
    return upstreamSeq
  }
  return windowSeq ?? fallbackSeq
}

export class LayoutStoreWatcher {
  private stopWatching: (() => void) | null = null
  hasStateWatcher = false

  get active(): boolean {
    return this.stopWatching !== null
  }

  sync(
    wanted: boolean,
    store: () => Pick<
      RuntimeStore,
      'onWorkspaceSessionWritten' | 'onWorkspaceSessionOperationEnded' | 'onStateWritten'
    > | null,
    callbacks: Parameters<typeof watchWorkspaceLayoutStore>[1],
    onStopped: () => void
  ): void {
    if (wanted && !this.stopWatching) {
      const watched = watchWorkspaceLayoutStore(store(), callbacks)
      this.stopWatching = watched.stop
      this.hasStateWatcher = watched.hasStateWatcher
    } else if (!wanted && this.stopWatching) {
      this.stopWatching()
      this.stopWatching = null
      this.hasStateWatcher = false
      onStopped()
    }
  }
}
