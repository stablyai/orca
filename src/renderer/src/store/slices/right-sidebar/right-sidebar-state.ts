import {
  clearBotPageChatHiddenOnSidePaneClose,
  type BotPageLayoutPreferences
} from '#shared/bots/layout/bot-page-layout'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { replaceRecordEntries } from '../../record-transitions/keyed-record-transitions'
import type {
  ActiveRightSidebarTab,
  ActivityBarPosition,
  RightSidebarExplorerView
} from '#shared/ui-chrome/ui-chrome-types'
import { escapeRegex } from '#shared/text/regex-escaping'
import { defaultFileSearchState } from '../editor/search/file-search-state'
import type { AppStoreGet, AppStoreSet } from '../../types'

// Why: never reset or reused, so a scan admitted before any seed can always tell it is stale,
// even after the seed is consumed or the workspace's search state is purged and recreated.
let lastFileSearchRevision = 0

export type RightSidebarState = {
  rightSidebarOpen: boolean
  /** In memory, set only on a bot page: the workspace choice its panel stands in for, which is what persists. */
  rightSidebarOpenBeforeBots: boolean | null
  rightSidebarWidth: number
  rightSidebarTab: ActiveRightSidebarTab
  /** In memory, set only on a bot page: the workspace tab its panel stands in for, which is what persists. */
  rightSidebarTabBeforeBots: ActiveRightSidebarTab | null
  rightSidebarExplorerView: RightSidebarExplorerView
  rightSidebarRouteRequestId: number
  /** An Explorer reveal targets a specific workspace. Other requests follow the active page. */
  rightSidebarRouteWorktreeId: string | null
  /** Whether the latest route asked Agents to focus its search box (keyboard activation of its tab). */
  rightSidebarRouteFocusesVaultSearch: boolean
  /** Set to ask the Agent Session Search panel to widen to all computers and focus its box. */
  aiVaultSearchFocusRequested: boolean
  /** Explicit folder choices for this session, retained when Settings unmounts the sidebar. */
  rightSidebarTabByWorktree: Record<string, ActiveRightSidebarTab>
  rightSidebarExplorerViewByWorktree: Record<string, RightSidebarExplorerView>
  /** In memory: the tab the mounted sidebar renders, which differs from rightSidebarTab when that tab is hidden here. */
  rightSidebarEffectiveTab: ActiveRightSidebarTab | null
  activityBarOrder: string[]
  /** Bot pages keep their own order, so their tabs never move workspace tabs. */
  activityBarBotOrder: string[]
  activityBarHidden: string[]
  setActivityBarOrder: (order: string[]) => void
  setActivityBarBotOrder: (order: string[]) => void
  setActivityBarHidden: (hidden: string[]) => void
  activityBarPosition: ActivityBarPosition
  toggleRightSidebar: () => void
  setRightSidebarOpen: (open: boolean) => void
  setRightSidebarWidth: (width: number) => void
  setRightSidebarTab: (tab: ActiveRightSidebarTab, options?: { focusVaultSearch?: boolean }) => void
  reconcileRightSidebarTab: (previous: ActiveRightSidebarTab, tab: ActiveRightSidebarTab) => void
  rememberRightSidebarTab: (workspaceKey: string, tab: ActiveRightSidebarTab | null) => void
  showRightSidebarFiles: () => void
  showRightSidebarSearch: (payload?: {
    query?: string | null
    includePattern?: string | null
  }) => void
  showAiVaultSearch: () => void
  clearAiVaultSearchFocusRequest: () => void
  setRightSidebarEffectiveTab: (tab: ActiveRightSidebarTab | null) => void
  setActivityBarPosition: (position: ActivityBarPosition) => void
}

function persistBotPageLayout(botPageLayout: BotPageLayoutPreferences): void {
  if (typeof window !== 'undefined' && typeof window.api?.ui?.set === 'function') {
    window.api.ui.set({ botPageLayout }).catch(console.error)
  }
}

function applyRightSidebarOpen(set: AppStoreSet, get: AppStoreGet, nextOpen: boolean): void {
  const current = get()
  const workspaceKey =
    !nextOpen && current.activeWorktreeId ? physicalWorkspaceOf(current.activeWorktreeId) : null
  const botPageLayout = current.botPageLayout
    ? clearBotPageChatHiddenOnSidePaneClose(current.botPageLayout, workspaceKey)
    : undefined
  const layoutChanged = botPageLayout !== undefined && botPageLayout !== current.botPageLayout
  set(
    layoutChanged ? { rightSidebarOpen: nextOpen, botPageLayout } : { rightSidebarOpen: nextOpen }
  )
  if (layoutChanged) {
    persistBotPageLayout(botPageLayout)
  }
}

export function createRightSidebarState(set: AppStoreSet, get: AppStoreGet): RightSidebarState {
  return {
    rightSidebarOpen: false,
    rightSidebarOpenBeforeBots: null,
    rightSidebarWidth: 280,
    rightSidebarTab: 'explorer',
    rightSidebarTabBeforeBots: null,
    rightSidebarExplorerView: 'files',
    rightSidebarRouteRequestId: 0,
    rightSidebarRouteWorktreeId: null,
    rightSidebarRouteFocusesVaultSearch: false,
    aiVaultSearchFocusRequested: false,
    rightSidebarTabByWorktree: {},
    rightSidebarExplorerViewByWorktree: {},
    rightSidebarEffectiveTab: null,
    activityBarPosition: 'top',
    activityBarOrder: [],
    activityBarBotOrder: [],
    activityBarHidden: [],
    setActivityBarOrder: (activityBarOrder) => set({ activityBarOrder }),
    setActivityBarBotOrder: (activityBarBotOrder) => set({ activityBarBotOrder }),
    setActivityBarHidden: (activityBarHidden) => set({ activityBarHidden }),
    toggleRightSidebar: () => applyRightSidebarOpen(set, get, !get().rightSidebarOpen),
    setRightSidebarOpen: (open) => applyRightSidebarOpen(set, get, open),
    setRightSidebarWidth: (width) => set({ rightSidebarWidth: width }),
    setRightSidebarTab: (tab, options) =>
      set((s) => ({
        rightSidebarTab: tab,
        rightSidebarRouteRequestId: s.rightSidebarRouteRequestId + 1,
        rightSidebarRouteWorktreeId: null,
        rightSidebarRouteFocusesVaultSearch: tab === 'vault' && options?.focusVaultSearch === true,
        ...(tab === 'explorer' ? { rightSidebarExplorerView: 'files' as const } : {})
      })),
    // Cleaning a stale global route must not issue a request against the currently visible folder.
    reconcileRightSidebarTab: (previous, tab) =>
      set((s) =>
        s.rightSidebarTab === previous
          ? {
              rightSidebarTab: tab,
              rightSidebarExplorerView: 'files',
              rightSidebarRouteFocusesVaultSearch: false
            }
          : {}
      ),
    rememberRightSidebarTab: (workspaceKey, tab) =>
      set((s) =>
        (s.rightSidebarTabByWorktree[workspaceKey] ?? null) === tab
          ? {}
          : {
              rightSidebarTabByWorktree: replaceRecordEntries(s.rightSidebarTabByWorktree, [
                [workspaceKey, tab]
              ])
            }
      ),
    showRightSidebarFiles: () =>
      set((s) => {
        const id = s.activeWorktreeId
        const search = id ? s.fileSearchStateByWorktree[id] : undefined
        const revision = ++lastFileSearchRevision
        return {
          rightSidebarOpen: true,
          rightSidebarTab: 'explorer',
          rightSidebarExplorerView: 'files',
          rightSidebarRouteRequestId: s.rightSidebarRouteRequestId + 1,
          rightSidebarRouteWorktreeId: null,
          ...(id && {
            rightSidebarExplorerViewByWorktree: {
              ...s.rightSidebarExplorerViewByWorktree,
              [id]: 'files'
            }
          }),
          ...(id &&
            search && {
              fileSearchStateByWorktree: {
                ...s.fileSearchStateByWorktree,
                [id]: {
                  ...search,
                  active: false,
                  query: '',
                  results: null,
                  resultOwner: null,
                  error: null,
                  loading: false,
                  collapsedFiles: new Set<string>(),
                  seedRequestId: undefined,
                  seedKind: undefined,
                  focusRequestId: undefined,
                  searchRevision: revision,
                  clearDraftRequestId: revision
                }
              }
            })
        }
      }),
    showRightSidebarSearch: (payload) =>
      set((s) => {
        const next = {
          rightSidebarOpen: true,
          rightSidebarTab: 'explorer' as const,
          rightSidebarExplorerView: 'files' as const,
          rightSidebarRouteRequestId: s.rightSidebarRouteRequestId + 1,
          rightSidebarRouteWorktreeId: null,
          ...(s.activeWorktreeId
            ? {
                rightSidebarExplorerViewByWorktree: {
                  ...s.rightSidebarExplorerViewByWorktree,
                  [s.activeWorktreeId]: 'files' as const
                }
              }
            : {})
        }
        if (!s.activeWorktreeId) {
          return next
        }

        const current = s.fileSearchStateByWorktree[s.activeWorktreeId] || defaultFileSearchState()
        const seedText = payload?.query?.trim() ? payload.query : null
        // Why: seeds are selected text, which regex mode would read as a pattern (`items[0]`, `getTotal(`).
        const query = seedText && current.useRegex ? escapeRegex(seedText) : seedText
        const includePattern = payload?.includePattern?.trim() ? payload.includePattern : null
        // Why: any folder glob seeds; the live draft, not the committed store query, decides the rerun.
        const shouldSeed = Boolean(query || includePattern)
        const shouldFocus = !shouldSeed
        const nextSearchState = {
          ...current,
          ...(query ? { query } : {}),
          ...(includePattern ? { includePattern } : {}),
          ...(shouldSeed
            ? {
                results: null,
                resultOwner: null,
                error: null,
                loading: false,
                searchRevision: ++lastFileSearchRevision,
                collapsedFiles: new Set<string>(),
                seedRequestId: (current.seedRequestId ?? 0) + 1,
                // A filters-only seed must not demote a still-pending query seed.
                seedKind:
                  query || (current.seedRequestId !== undefined && current.seedKind === 'query')
                    ? ('query' as const)
                    : ('filters' as const),
                // Why: a query covers the tree from this commit, so the hidden tree never loads first;
                // a filters seed leaves `active` to the field, which owns whether a query is shown.
                ...(query ? { active: true } : {})
              }
            : {}),
          ...(shouldFocus ? { focusRequestId: (current.focusRequestId ?? 0) + 1 } : {})
        }

        return {
          ...next,
          fileSearchStateByWorktree: {
            ...s.fileSearchStateByWorktree,
            [s.activeWorktreeId]: nextSearchState
          }
        }
      }),
    // Settings sends the user here; the panel owns scope, so this asks rather than writes.
    showAiVaultSearch: () =>
      set((s) => ({
        rightSidebarOpen: true,
        rightSidebarTab: 'vault' as const,
        rightSidebarRouteRequestId: s.rightSidebarRouteRequestId + 1,
        rightSidebarRouteWorktreeId: null,
        aiVaultSearchFocusRequested: true
      })),
    clearAiVaultSearchFocusRequest: () => set({ aiVaultSearchFocusRequested: false }),
    setRightSidebarEffectiveTab: (tab) =>
      set((s) => (s.rightSidebarEffectiveTab === tab ? {} : { rightSidebarEffectiveTab: tab })),
    setActivityBarPosition: (position) => set({ activityBarPosition: position })
  }
}
