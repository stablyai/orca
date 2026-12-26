import type { MobileProjectSectionCatalog } from '../../../../shared/sidebar-list/catalog/mobile-project-sections-contract'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import type { AppState } from '@/store/types'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import type { MobileSessionPublicationSources } from './mobile-session-dirty-workspaces'
import type { CatalogOwnerState } from './catalog-owner-equality'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionSnapshotTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  BrowserPagesProjectionCache,
  BrowserWorkspacesProjectionCache,
  EditorDraftHashCache,
  MobileSessionWorktreeInputs,
  OpenFileIndexes,
  OpenFilesProjectionCache,
  TabsProjectionCache,
  UnifiedTabsProjectionCache
} from './types'
import {
  isOwnWorkspaceKey,
  ownWorkspaceKeys
} from '@/lib/workspace/ownership/own-workspace-entries'
import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'

export const NO_TRANSPORT_GRACE_MS = 10_000
export const RUNTIME_GRAPH_SYNC_COALESCE_MS = 64

export const EMPTY_ACTIVE_BROWSER_TAB_ID_BY_WORKTREE: AppState['activeBrowserTabIdByWorktree'] = {}
export const EMPTY_BROWSER_TABS_BY_WORKTREE: AppState['browserTabsByWorktree'] = {}
export const EMPTY_BROWSER_PAGES_BY_WORKSPACE: AppState['browserPagesByWorkspace'] = {}
export const EMPTY_LAYOUT_BY_WORKTREE: AppState['layoutByWorktree'] = {}
export const EMPTY_NARROWED_BY_KEY: ReadonlyMap<string, never> = new Map<string, never>()
export const EMPTY_WORKTREE_TERMINAL_TABS: AppState['tabsByWorktree'][string] = []
export const EMPTY_WORKTREE_BROWSER_WORKSPACES: AppState['browserTabsByWorktree'][string] = []
export const EMPTY_WORKTREE_UNIFIED_TABS: AppState['unifiedTabsByWorktree'][string] = []
export const EMPTY_WORKTREE_TAB_GROUPS: AppState['groupsByWorktree'][string] = []
export const EMPTY_WORKTREE_OPEN_FILE_IDS: readonly string[] = []

export const mobilePublicationEpoch = `renderer:${createBrowserUuid()}`

function noPublishedProjectSectionCatalog(): MobileProjectSectionCatalog | null {
  return null
}

function noUnifiedTabsProjectionCache(): UnifiedTabsProjectionCache | null {
  return null
}

function noMobileSessionPublicationSources(): MobileSessionPublicationSources | null {
  return null
}

type MobileSessionWorktreeIdSources = readonly [
  AppState['tabsByWorktree'],
  AppState['groupsByWorktree'],
  AppState['unifiedTabsByWorktree'],
  AppState['browserTabsByWorktree'],
  AppState['openFiles']
]

type IdSetCache<TSource> = { source: TSource; ids: ReadonlySet<string> }

function noIdSetCache<TSource>(): IdSetCache<TSource> | null {
  return null
}

function noWindowViewSources(): readonly unknown[] | null {
  return null
}

export type MainListedWorkspacesMemo = {
  ownerSources: readonly unknown[]
  ownerState: CatalogOwnerState
  activeWorktree: AppState['activeWorktreeId']
  activeExecutionHost: AppState['activeWorkspaceExecutionHostId']
  surfaceMaps: readonly [
    AppState['tabsByWorktree'],
    AppState['groupsByWorktree'],
    AppState['unifiedTabsByWorktree'],
    AppState['browserTabsByWorktree']
  ]
  openFilesSnapshot: AppState['openFiles']
  /** Workspaces with a mobile surface where main does not list terminals. */
  nonMainWorkspaces: Set<string>
}

function noMainListedWorkspacesMemo(): MainListedWorkspacesMemo | null {
  return null
}

function noPublishedChatFolders(): Readonly<Record<string, string>> {
  return {}
}

export const graphState = {
  syncScheduled: false,
  syncInFlight: false,
  syncPendingAfterFlight: false,
  syncEnabled: false,
  syncTimer: null as ReturnType<typeof setTimeout> | null,
  getStoreState: null as (() => AppState) | null,
  mobileSessionSnapshotCacheByWorktree: new Map<
    string,
    {
      /** Workspace-keyed source references the inputs were built from. */
      sources: readonly unknown[]
      mappingRevision: number
      inputs: MobileSessionWorktreeInputs
      content: MobileSessionContent
      snapshot: RuntimeMobileSessionTabsSnapshot
    }
  >(),
  mobileSessionPublicationSources: noMobileSessionPublicationSources(),
  publishedMobileSessionSnapshotByWorktree: new Map<string, RuntimeMobileSessionTabsSnapshot>(),
  cachedTabsProjection: null as TabsProjectionCache | null,
  cachedUnifiedTabsProjection: noUnifiedTabsProjectionCache(),
  cachedOpenFilesProjection: null as OpenFilesProjectionCache | null,
  cachedBrowserWorkspacesProjection: null as BrowserWorkspacesProjectionCache | null,
  cachedBrowserPagesProjection: null as BrowserPagesProjectionCache | null,
  cachedOpenFileIndexesSource: null as AppState['openFiles'] | null,
  cachedOpenFileIndexes: null as OpenFileIndexes | null,
  cachedEditorDraftHashes: null as EditorDraftHashCache | null,
  cachedLiveFolderWorkspaceIds: noIdSetCache<AppState['folderWorkspaces']>(),
  cachedMobileSessionWorktreeIds: noIdSetCache<MobileSessionWorktreeIdSources>(),
  mobileSessionSnapshotVersion: 0,
  /** Last group grid sizes main accepted, so a refit republishes only when one changed. */
  publishedTerminalGroupGridSizesKey: '',
  /** Last sidebar Project catalog main accepted, so the graph carries it only when it changed. */
  publishedProjectSectionCatalog: noPublishedProjectSectionCatalog(),
  /** Selected chats' folders in the last graph built; empty again when that graph was refused. */
  publishedChatFolders: noPublishedChatFolders(),
  /** Each main-owned workspace's view as main last accepted it, as JSON. */
  publishedWindowViews: new Map<string, string>(),
  /** The store slices the last view report read; null forces the next one. */
  windowViewSources: noWindowViewSources(),
  /** Incremental non-main-owned workspace set for main-owned layout builds. */
  mainListedWorkspacesMemo: noMainListedWorkspacesMemo(),
  /** Monotonic epoch incremented on backend restart so in-flight pre-restart commits are dropped. */
  backendResetEpoch: 0
}

/** Clears incremental publication caches so a replacement backend receives a complete graph snapshot. */
export function resetRuntimeGraphSyncForBackendRestart(): void {
  graphState.backendResetEpoch += 1
  graphState.publishedMobileSessionSnapshotByWorktree.clear()
  graphState.publishedTerminalGroupGridSizesKey = ''
  graphState.publishedProjectSectionCatalog = null
  graphState.publishedChatFolders = {}
  graphState.publishedWindowViews.clear()
  graphState.windowViewSources = null
}

export function getLiveFolderWorkspaceIds(state: AppState): ReadonlySet<string> {
  const folderWorkspaces = selectFolderWorkspaces(state)
  const cached = graphState.cachedLiveFolderWorkspaceIds
  if (cached && cached.source === folderWorkspaces) {
    return cached.ids
  }
  const ids = new Set((folderWorkspaces ?? []).map((workspace) => workspace.id))
  graphState.cachedLiveFolderWorkspaceIds = { source: folderWorkspaces, ids }
  return ids
}

/** Every workspace with a mobile-publishable surface; rebuilt only when a source collection changes. */
export function getMobileSessionWorktreeIds(
  state: AppState,
  browserTabsByWorktree: AppState['browserTabsByWorktree']
): ReadonlySet<string> {
  const sources: MobileSessionWorktreeIdSources = [
    state.tabsByWorktree,
    state.groupsByWorktree,
    state.unifiedTabsByWorktree,
    browserTabsByWorktree,
    state.openFiles
  ]
  const cached = graphState.cachedMobileSessionWorktreeIds
  if (cached && cached.source.every((source, index) => source === sources[index])) {
    return cached.ids
  }
  if (cached && cached.source[4] === state.openFiles) {
    const addedKeys: string[] = []
    const deletedKeys: string[] = []
    const collectAddressed = (
      prev: Readonly<Record<string, unknown>>,
      next: Readonly<Record<string, unknown>>
    ): boolean => {
      if (prev === next) {
        return true
      }
      const changes = readRecordChanges(next, prev)
      if (changes?.kind !== 'addressed') {
        return false
      }
      for (const key of changes.added) {
        if (isOwnWorkspaceKey(key)) {
          addedKeys.push(key)
        }
      }
      for (const key of changes.deleted) {
        if (isOwnWorkspaceKey(key)) {
          deletedKeys.push(key)
        }
      }
      return true
    }
    if (
      collectAddressed(cached.source[0], sources[0]) &&
      collectAddressed(cached.source[1], sources[1]) &&
      collectAddressed(cached.source[2], sources[2]) &&
      collectAddressed(cached.source[3], sources[3])
    ) {
      let nextIds: Set<string> | null = null
      for (const key of addedKeys) {
        if (!cached.ids.has(key)) {
          ;(nextIds ??= new Set(cached.ids)).add(key)
        }
      }
      for (const key of deletedKeys) {
        if (
          (nextIds ?? cached.ids).has(key) &&
          !Object.hasOwn(state.tabsByWorktree, key) &&
          !Object.hasOwn(state.groupsByWorktree, key) &&
          !Object.hasOwn(state.unifiedTabsByWorktree, key) &&
          !Object.hasOwn(browserTabsByWorktree, key) &&
          !state.openFiles.some((file) => file.worktreeId === key)
        ) {
          ;(nextIds ??= new Set(cached.ids)).delete(key)
        }
      }
      cached.source = sources
      if (nextIds) {
        cached.ids = nextIds
      }
      return cached.ids
    }
  }
  // A viewed teammate's workspace is theirs, never published as this window's.
  const ids = new Set<string>([
    ...ownWorkspaceKeys(state.tabsByWorktree),
    ...ownWorkspaceKeys(state.groupsByWorktree),
    ...ownWorkspaceKeys(state.unifiedTabsByWorktree),
    ...ownWorkspaceKeys(browserTabsByWorktree),
    ...state.openFiles.map((file) => file.worktreeId).filter(isOwnWorkspaceKey)
  ])
  graphState.cachedMobileSessionWorktreeIds = { source: sources, ids }
  return ids
}

export { collectAmbiguousTerminalTabIds } from './ambiguous-terminal-tabs'

// Keyed by one workspace's tab array, which the store replaces on change, so unchanged workspaces reuse it.
const uniqueTabsByIdByWorktreeTabs = new WeakMap<
  readonly TerminalTab[],
  ReadonlyMap<string, TerminalTab | null>
>()

/** Look up a mounted tab in its worktree without indexing every worktree in the store. */
export function findUniqueWorktreeTerminalTab(
  tabsByWorktree: AppState['tabsByWorktree'],
  worktreeId: string,
  tabId: string
): TerminalTab | undefined {
  const tabs = tabsByWorktree[worktreeId]
  if (!tabs) {
    return undefined
  }
  let byId = uniqueTabsByIdByWorktreeTabs.get(tabs)
  if (!byId) {
    const index = new Map<string, TerminalTab | null>()
    for (const tab of tabs) {
      // Duplicate persisted tab IDs cannot prove mounted PTY ownership.
      index.set(tab.id, index.has(tab.id) ? null : tab)
    }
    uniqueTabsByIdByWorktreeTabs.set(tabs, index)
    byId = index
  }
  return byId.get(tabId) ?? undefined
}

// Structural equality under JSON-serialization semantics (undefined-valued keys are absent).
export function jsonContentEquals(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false
    }
    return a.every((item, index) => jsonContentEquals(item, b[index]))
  }
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
    return false
  }
  const aRecord = a as Record<string, unknown>
  const bRecord = b as Record<string, unknown>
  for (const key of Object.keys(aRecord)) {
    if (!jsonContentEquals(aRecord[key], bRecord[key])) {
      return false
    }
  }
  for (const key of Object.keys(bRecord)) {
    if (bRecord[key] !== undefined && aRecord[key] === undefined) {
      return false
    }
  }
  return true
}

export type MobileSessionContent = {
  activeGroupId: string | null
  activeTabId: string | null
  activeTabType: RuntimeMobileSessionSnapshotTab['type'] | null
  tabGroups?: NonNullable<RuntimeMobileSessionTabsSnapshot['tabGroups']>
  tabGroupLayout?: RuntimeMobileSessionTabsSnapshot['tabGroupLayout']
  browserPageInventory?: RuntimeMobileSessionTabsSnapshot['browserPageInventory']
  tabs: RuntimeMobileSessionSnapshotTab[]
}
