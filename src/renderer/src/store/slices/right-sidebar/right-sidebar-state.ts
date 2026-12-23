import { rememberBotPanelClosed, rightSidebarBotId } from './bot-panel-preference'
import type { AppState } from '../../types'
import type { EditorGet, EditorSet } from '../editor/types/editor-set-get'
import type {
  ActiveRightSidebarTab,
  ActivityBarPosition,
  RightSidebarExplorerView
} from '../../../../../shared/ui-chrome/ui-chrome-types'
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
  rightSidebarExplorerView: RightSidebarExplorerView
  rightSidebarRouteRequestId: number
  /** Last explicit visibility change, independent of tab routes and navigation restores. */
  rightSidebarVisibilityRequest: { botId: string | null } | null
  /** Whether the latest route asked Agents to focus its search box (keyboard activation of its tab). */
  rightSidebarRouteFocusesVaultSearch: boolean
  /** Set to ask the Agent Session Search panel to widen to all computers and focus its box. */
  aiVaultSearchFocusRequested: boolean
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
  setRightSidebarOpenFromPlugin: (open: boolean) => boolean
  setRightSidebarWidth: (width: number) => void
  setRightSidebarTab: (tab: ActiveRightSidebarTab, options?: { focusVaultSearch?: boolean }) => void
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

// A bot can reveal a tab or change visibility before the navigation effect runs.
// Save the workspace choice on the first such action, before another write can hide it.
function sidebarVisibility(state: AppState, open: boolean, botId = rightSidebarBotId(state)) {
  return {
    rightSidebarOpen: open,
    rightSidebarOpenBeforeBots: botId
      ? (state.rightSidebarOpenBeforeBots ?? state.rightSidebarOpen)
      : null
  }
}

export function createRightSidebarState(set: EditorSet, get: EditorGet): RightSidebarState {
  return {
    rightSidebarOpen: false,
    rightSidebarOpenBeforeBots: null,
    rightSidebarWidth: 280,
    rightSidebarTab: 'explorer',
    rightSidebarTabBeforeBots: null,
    rightSidebarExplorerView: 'files',
    rightSidebarRouteRequestId: 0,
    rightSidebarVisibilityRequest: null,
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
    toggleRightSidebar: () => {
      const state = get()
      const botId = rightSidebarBotId(state)
      const open = !state.rightSidebarOpen
      // An intervening plugin write can hide this choice from the next render.
      if (botId) {
        rememberBotPanelClosed(botId, !open)
      }
      set({ ...sidebarVisibility(state, open, botId), rightSidebarVisibilityRequest: { botId } })
    },
    setRightSidebarOpen: (open) => set((s) => sidebarVisibility(s, open)),
    setRightSidebarOpenFromPlugin: (open) => {
      const state = get()
      if (state.rightSidebarOpen === open) {
        return false
      }
      const botId = rightSidebarBotId(state)
      set({ ...sidebarVisibility(state, open, botId), rightSidebarVisibilityRequest: { botId } })
      return true
    },
    setRightSidebarWidth: (width) => set({ rightSidebarWidth: width }),
    setRightSidebarTab: (tab, options) =>
      set((s) => ({
        rightSidebarTab: tab,
        rightSidebarRouteRequestId: s.rightSidebarRouteRequestId + 1,
        rightSidebarRouteFocusesVaultSearch: tab === 'vault' && options?.focusVaultSearch === true,
        ...(tab === 'explorer' ? { rightSidebarExplorerView: 'files' as const } : {})
      })),
    showRightSidebarFiles: () =>
      set((s) => {
        const id = s.activeWorktreeId
        const search = id ? s.fileSearchStateByWorktree[id] : undefined
        const revision = ++lastFileSearchRevision
        return {
          ...sidebarVisibility(s, true),
          rightSidebarTab: 'explorer',
          rightSidebarExplorerView: 'files',
          rightSidebarRouteRequestId: s.rightSidebarRouteRequestId + 1,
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
          ...sidebarVisibility(s, true),
          rightSidebarTab: 'explorer' as const,
          rightSidebarExplorerView: 'files' as const,
          rightSidebarRouteRequestId: s.rightSidebarRouteRequestId + 1,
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
        ...sidebarVisibility(s, true),
        rightSidebarTab: 'vault' as const,
        rightSidebarRouteRequestId: s.rightSidebarRouteRequestId + 1,
        aiVaultSearchFocusRequested: true
      })),
    clearAiVaultSearchFocusRequest: () => set({ aiVaultSearchFocusRequested: false }),
    setRightSidebarEffectiveTab: (tab) =>
      set((s) => (s.rightSidebarEffectiveTab === tab ? {} : { rightSidebarEffectiveTab: tab })),
    setActivityBarPosition: (position) => set({ activityBarPosition: position })
  }
}
