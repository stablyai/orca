import type { EditorGet, EditorSet } from '../editor/types/editor-set-get'
import type {
  ActiveRightSidebarTab,
  ActivityBarPosition,
  RightSidebarExplorerView
} from '../../../../../shared/ui-chrome/ui-chrome-types'
import {
  clampRightSidebarSplitRatio,
  DEFAULT_RIGHT_SIDEBAR_SPLIT_RATIO
} from '../../../../../shared/ui-chrome/right-sidebar-split'
import { defaultFileSearchState } from '../editor/search/file-search-state'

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
  rightSidebarSecondaryTab: ActiveRightSidebarTab | null
  /** In memory, set only on a bot page: undefined when uncaptured, null when the workspace was unsplit. */
  rightSidebarSecondaryTabBeforeBots: ActiveRightSidebarTab | null | undefined
  rightSidebarSplitRatio: number
  rightSidebarExplorerView: RightSidebarExplorerView
  rightSidebarRouteRequestId: number
  /** Whether the latest route asked Agents to focus its search box (keyboard activation of its tab). */
  rightSidebarRouteFocusesVaultSearch: boolean
  /** Set to ask the Agent Session Search panel to widen to all computers and focus its box. */
  aiVaultSearchFocusRequested: boolean
  rightSidebarTabByWorktree: Record<string, ActiveRightSidebarTab>
  rightSidebarExplorerViewByWorktree: Record<string, RightSidebarExplorerView>
  /** In memory: the tab the mounted sidebar renders, which differs from rightSidebarTab when that tab is hidden here. */
  rightSidebarEffectiveTab: ActiveRightSidebarTab | null
  /** In memory: the lower-split tab the mounted sidebar renders, or null when unsplit or hidden here. */
  rightSidebarSecondaryEffectiveTab: ActiveRightSidebarTab | null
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
  setRightSidebarSecondaryTab: (tab: ActiveRightSidebarTab | null) => void
  setRightSidebarSplitTabs: (
    primaryTab: ActiveRightSidebarTab,
    secondaryTab: ActiveRightSidebarTab | null
  ) => void
  setRightSidebarSplitRatio: (ratio: number) => void
  swapRightSidebarSplitTabs: () => void
  showRightSidebarFiles: () => void
  showRightSidebarSearch: (payload?: {
    query?: string | null
    includePattern?: string | null
  }) => void
  showAiVaultSearch: () => void
  clearAiVaultSearchFocusRequest: () => void
  setRightSidebarEffectiveTab: (tab: ActiveRightSidebarTab | null) => void
  setRightSidebarSecondaryEffectiveTab: (tab: ActiveRightSidebarTab | null) => void
  setActivityBarPosition: (position: ActivityBarPosition) => void
}

export function createRightSidebarState(set: EditorSet, _get: EditorGet): RightSidebarState {
  return {
    rightSidebarOpen: false,
    rightSidebarOpenBeforeBots: null,
    rightSidebarWidth: 280,
    rightSidebarTab: 'explorer',
    rightSidebarTabBeforeBots: null,
    rightSidebarSecondaryTab: null,
    rightSidebarSecondaryTabBeforeBots: undefined,
    rightSidebarSplitRatio: DEFAULT_RIGHT_SIDEBAR_SPLIT_RATIO,
    rightSidebarExplorerView: 'files',
    rightSidebarRouteRequestId: 0,
    rightSidebarRouteFocusesVaultSearch: false,
    aiVaultSearchFocusRequested: false,
    rightSidebarTabByWorktree: {},
    rightSidebarExplorerViewByWorktree: {},
    rightSidebarEffectiveTab: null,
    rightSidebarSecondaryEffectiveTab: null,
    activityBarPosition: 'top',
    activityBarOrder: [],
    activityBarBotOrder: [],
    activityBarHidden: [],
    setActivityBarOrder: (activityBarOrder) => set({ activityBarOrder }),
    setActivityBarBotOrder: (activityBarBotOrder) => set({ activityBarBotOrder }),
    setActivityBarHidden: (activityBarHidden) => set({ activityBarHidden }),
    toggleRightSidebar: () => set((s) => ({ rightSidebarOpen: !s.rightSidebarOpen })),
    setRightSidebarOpen: (open) => set({ rightSidebarOpen: open }),
    setRightSidebarWidth: (width) => set({ rightSidebarWidth: width }),
    setRightSidebarTab: (tab, options) =>
      set((s) => {
        // Selecting the tab already open in the lower split swaps slots instead of duplicating it.
        const currentPrimary = s.rightSidebarEffectiveTab ?? s.rightSidebarTab
        const swap = s.rightSidebarSecondaryTab !== null && s.rightSidebarSecondaryTab === tab
        return {
          rightSidebarTab: tab,
          ...(swap
            ? { rightSidebarSecondaryTab: currentPrimary === tab ? null : currentPrimary }
            : {}),
          rightSidebarRouteRequestId: s.rightSidebarRouteRequestId + 1,
          rightSidebarRouteFocusesVaultSearch:
            tab === 'vault' && options?.focusVaultSearch === true,
          ...(tab === 'explorer' ? { rightSidebarExplorerView: 'files' as const } : {})
        }
      }),
    setRightSidebarSecondaryTab: (tab) =>
      set((s) => {
        if (tab === null) {
          return s.rightSidebarSecondaryTab === null ? {} : { rightSidebarSecondaryTab: null }
        }
        const currentPrimary = s.rightSidebarEffectiveTab ?? s.rightSidebarTab
        if (tab === currentPrimary) {
          return s.rightSidebarSecondaryTab !== null && s.rightSidebarSecondaryTab !== tab
            ? {
                rightSidebarTab: s.rightSidebarSecondaryTab,
                rightSidebarSecondaryTab: tab,
                rightSidebarRouteRequestId: s.rightSidebarRouteRequestId + 1,
                rightSidebarRouteFocusesVaultSearch: false
              }
            : {}
        }
        return s.rightSidebarSecondaryTab === tab
          ? {}
          : {
              rightSidebarOpen: true,
              rightSidebarSecondaryTab: tab
            }
      }),
    setRightSidebarSplitTabs: (primaryTab, secondaryTab) =>
      set((s) => ({
        rightSidebarOpen: true,
        rightSidebarTab: primaryTab,
        rightSidebarSecondaryTab: secondaryTab === primaryTab ? null : secondaryTab,
        rightSidebarRouteRequestId: s.rightSidebarRouteRequestId + 1,
        rightSidebarRouteFocusesVaultSearch: false
      })),
    setRightSidebarSplitRatio: (ratio) =>
      set((s) => {
        const clamped = clampRightSidebarSplitRatio(ratio)
        return clamped === undefined || clamped === s.rightSidebarSplitRatio
          ? {}
          : { rightSidebarSplitRatio: clamped }
      }),
    swapRightSidebarSplitTabs: () =>
      set((s) => {
        const currentPrimary = s.rightSidebarEffectiveTab ?? s.rightSidebarTab
        if (s.rightSidebarSecondaryTab === null || s.rightSidebarSecondaryTab === currentPrimary) {
          return {}
        }
        return {
          rightSidebarTab: s.rightSidebarSecondaryTab,
          rightSidebarSecondaryTab: currentPrimary,
          rightSidebarRouteRequestId: s.rightSidebarRouteRequestId + 1,
          rightSidebarRouteFocusesVaultSearch: false
        }
      }),
    showRightSidebarFiles: () =>
      set((s) => {
        const id = s.activeWorktreeId
        const search = id ? s.fileSearchStateByWorktree[id] : undefined
        const revision = ++lastFileSearchRevision
        const explorerInSecondary = s.rightSidebarSecondaryTab === 'explorer'
        return {
          rightSidebarOpen: true,
          ...(explorerInSecondary ? {} : { rightSidebarTab: 'explorer' as const }),
          rightSidebarExplorerView: 'files',
          rightSidebarRouteRequestId: s.rightSidebarRouteRequestId + 1,
          rightSidebarRouteFocusesVaultSearch: false,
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
        const explorerInSecondary = s.rightSidebarSecondaryTab === 'explorer'
        const next = {
          rightSidebarOpen: true,
          ...(explorerInSecondary ? {} : { rightSidebarTab: 'explorer' as const }),
          rightSidebarExplorerView: 'files' as const,
          rightSidebarRouteRequestId: s.rightSidebarRouteRequestId + 1,
          rightSidebarRouteFocusesVaultSearch: false,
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

        const query = payload?.query?.trim() ? payload.query : null
        const includePattern = payload?.includePattern?.trim() ? payload.includePattern : null
        const current = s.fileSearchStateByWorktree[s.activeWorktreeId] || defaultFileSearchState()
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
        ...(s.rightSidebarSecondaryTab === 'vault' ? {} : { rightSidebarTab: 'vault' as const }),
        rightSidebarRouteRequestId: s.rightSidebarRouteRequestId + 1,
        rightSidebarRouteFocusesVaultSearch: false,
        aiVaultSearchFocusRequested: true
      })),
    clearAiVaultSearchFocusRequest: () => set({ aiVaultSearchFocusRequested: false }),
    setRightSidebarEffectiveTab: (tab) =>
      set((s) => (s.rightSidebarEffectiveTab === tab ? {} : { rightSidebarEffectiveTab: tab })),
    setRightSidebarSecondaryEffectiveTab: (tab) =>
      set((s) =>
        s.rightSidebarSecondaryEffectiveTab === tab
          ? {}
          : { rightSidebarSecondaryEffectiveTab: tab }
      ),
    setActivityBarPosition: (position) => set({ activityBarPosition: position })
  }
}
