import type { EditorGet, EditorSet } from '../editor/types/editor-set-get'
import type {
  ActiveRightSidebarTab,
  ActivityBarPosition,
  RightSidebarExplorerView
} from '../../../../../shared/ui-chrome/ui-chrome-types'
import { defaultFileSearchState } from '../editor/search/file-search-state'
import {
  selectRightSidebarOwnerId,
  selectWorktreeCreationSurfaceShown,
  type WorktreeCreationSurfaceState
} from '@/lib/workspace/creation/worktree-creation-surface-state'

type SidebarRequestState = WorktreeCreationSurfaceState & { rightSidebarRouteRequestId: number }

export function nextRightSidebarRoute(state: SidebarRequestState) {
  return {
    rightSidebarRouteRequestId: state.rightSidebarRouteRequestId + 1,
    rightSidebarRouteDuringCreation: selectWorktreeCreationSurfaceShown(state)
  }
}

export function requestRightSidebarOpen(state: WorktreeCreationSurfaceState, open: boolean) {
  return {
    rightSidebarOpen: open,
    rightSidebarOpenRequest: { open, duringCreation: selectWorktreeCreationSurfaceShown(state) }
  }
}

export type RightSidebarState = {
  rightSidebarOpen: boolean
  /** Explicit requests carry their origin through a batched creation cancel. */
  rightSidebarOpenRequest: { open: boolean; duringCreation: boolean } | null
  rightSidebarWidth: number
  rightSidebarTab: ActiveRightSidebarTab
  rightSidebarExplorerView: RightSidebarExplorerView
  rightSidebarRouteRequestId: number
  rightSidebarRouteDuringCreation: boolean
  rightSidebarHandledRouteRequestId: number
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
  setRightSidebarWidth: (width: number) => void
  setRightSidebarTab: (tab: ActiveRightSidebarTab, options?: { focusVaultSearch?: boolean }) => void
  setRightSidebarExplorerView: (view: RightSidebarExplorerView) => void
  showRightSidebarFiles: () => void
  showRightSidebarSearch: (payload?: {
    query?: string | null
    includePattern?: string | null
  }) => void
  showAiVaultSearch: () => void
  clearAiVaultSearchFocusRequest: () => void
  setRightSidebarEffectiveTab: (
    tab: ActiveRightSidebarTab | null,
    route?: { requestId: number; folderWorkspaceId: string | null }
  ) => void
  setActivityBarPosition: (position: ActivityBarPosition) => void
}

export function createRightSidebarState(set: EditorSet, _get: EditorGet): RightSidebarState {
  return {
    rightSidebarOpen: false,
    rightSidebarOpenRequest: null,
    rightSidebarWidth: 280,
    rightSidebarTab: 'explorer',
    rightSidebarExplorerView: 'files',
    rightSidebarRouteRequestId: 0,
    rightSidebarRouteDuringCreation: false,
    rightSidebarHandledRouteRequestId: 0,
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
    toggleRightSidebar: () => set((s) => requestRightSidebarOpen(s, !s.rightSidebarOpen)),
    setRightSidebarOpen: (open) => set((s) => requestRightSidebarOpen(s, open)),
    setRightSidebarWidth: (width) => set({ rightSidebarWidth: width }),
    setRightSidebarTab: (tab, options) =>
      set((s) => ({
        rightSidebarTab: tab,
        ...nextRightSidebarRoute(s),
        rightSidebarRouteFocusesVaultSearch: tab === 'vault' && options?.focusVaultSearch === true,
        ...(tab === 'explorer' ? { rightSidebarExplorerView: 'files' as const } : {})
      })),
    // Per-workspace memory goes to the sidebar's owner: none while a workspace is being created,
    // whose panel picks stay global so the prior workspace's saved view and search are untouched.
    setRightSidebarExplorerView: (view) =>
      set((s) => {
        const ownerId = selectRightSidebarOwnerId(s)
        return {
          rightSidebarExplorerView: view,
          ...nextRightSidebarRoute(s),
          ...(ownerId
            ? {
                rightSidebarExplorerViewByWorktree: {
                  ...s.rightSidebarExplorerViewByWorktree,
                  [ownerId]: view
                }
              }
            : {})
        }
      }),
    showRightSidebarFiles: () =>
      set((s) => {
        const ownerId = selectRightSidebarOwnerId(s)
        return {
          ...requestRightSidebarOpen(s, true),
          rightSidebarTab: 'explorer',
          rightSidebarExplorerView: 'files',
          ...nextRightSidebarRoute(s),
          ...(ownerId
            ? {
                rightSidebarExplorerViewByWorktree: {
                  ...s.rightSidebarExplorerViewByWorktree,
                  [ownerId]: 'files'
                }
              }
            : {})
        }
      }),
    showRightSidebarSearch: (payload) =>
      set((s) => {
        const ownerId = selectRightSidebarOwnerId(s)
        const next = {
          ...requestRightSidebarOpen(s, true),
          rightSidebarTab: 'explorer' as const,
          rightSidebarExplorerView: 'search' as const,
          ...nextRightSidebarRoute(s),
          ...(ownerId
            ? {
                rightSidebarExplorerViewByWorktree: {
                  ...s.rightSidebarExplorerViewByWorktree,
                  [ownerId]: 'search' as const
                }
              }
            : {})
        }
        if (!ownerId) {
          return next
        }

        const query = payload?.query?.trim() ? payload.query : null
        const includePattern = payload?.includePattern?.trim() ? payload.includePattern : null
        const current = s.fileSearchStateByWorktree[ownerId] || defaultFileSearchState()
        const shouldSeed = Boolean(query || (includePattern && current.query.trim()))
        const shouldFocus = !shouldSeed
        const nextSearchState = {
          ...current,
          ...(query ? { query } : {}),
          ...(includePattern ? { includePattern } : {}),
          ...(shouldSeed
            ? {
                results: null,
                resultOwner: null,
                loading: false,
                collapsedFiles: new Set<string>(),
                seedRequestId: (current.seedRequestId ?? 0) + 1
              }
            : {}),
          ...(shouldFocus ? { focusRequestId: (current.focusRequestId ?? 0) + 1 } : {})
        }

        return {
          ...next,
          fileSearchStateByWorktree: {
            ...s.fileSearchStateByWorktree,
            [ownerId]: nextSearchState
          }
        }
      }),
    // Settings sends the user here; the panel owns scope, so this asks rather than writes.
    showAiVaultSearch: () =>
      set((s) => ({
        ...requestRightSidebarOpen(s, true),
        rightSidebarTab: 'vault' as const,
        ...nextRightSidebarRoute(s),
        aiVaultSearchFocusRequested: true
      })),
    clearAiVaultSearchFocusRequest: () => set({ aiVaultSearchFocusRequested: false }),
    setRightSidebarEffectiveTab: (tab, route) =>
      set((s) => {
        if (!route) {
          return s.rightSidebarEffectiveTab === tab ? s : { rightSidebarEffectiveTab: tab }
        }
        if (route.requestId !== s.rightSidebarRouteRequestId) {
          return s
        }
        const id = route.folderWorkspaceId
        // Cancel can display a workspace fallback while the stored route still belongs to creation.
        const remember =
          tab &&
          id &&
          !s.rightSidebarRouteDuringCreation &&
          selectRightSidebarOwnerId(s) === id &&
          s.rightSidebarTabByWorktree[id] !== tab
        if (
          !remember &&
          s.rightSidebarEffectiveTab === tab &&
          s.rightSidebarHandledRouteRequestId === route.requestId
        ) {
          return s
        }
        return {
          rightSidebarEffectiveTab: tab,
          rightSidebarHandledRouteRequestId: route.requestId,
          ...(remember
            ? { rightSidebarTabByWorktree: { ...s.rightSidebarTabByWorktree, [id]: tab } }
            : {})
        }
      }),
    setActivityBarPosition: (position) => set({ activityBarPosition: position })
  }
}
