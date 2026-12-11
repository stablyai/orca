import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type {
  Tab,
  TabContentType,
  TabGroup,
  TabGroupLayoutNode
} from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import type { WorkspaceSessionHydrationOptions } from '@/lib/workspace/persistence/workspace-session-hydration-keys'

export type TabPinOptions = { recordInteraction?: boolean; layoutOwnerHandled?: boolean }

export type TabSplitDirection = 'left' | 'right' | 'up' | 'down'

/** A new group beside `sourceGroupId`, created in the same update as the tab that fills it. */
export type TabSplitTarget = {
  sourceGroupId: string
  splitDirection: TabSplitDirection
  /** false leaves the worktree's active group where it was. */
  activate?: boolean
  /** The new group is the workspace's floating group, which is never activated. */
  floating?: true
}

export type TabDragActivationSnapshot = {
  activeGroupId: string | null
  activeTabIdByGroup: Record<string, string | null>
}

export type TabsSlice = {
  unifiedTabsByWorktree: Record<string, Tab[]>
  groupsByWorktree: Record<string, TabGroup[]>
  activeGroupIdByWorktree: Record<string, string>
  /** Window-only: group id to worktree id for groups a chat split opened as a chooser. Never saved or sent. */
  splitLandingGroupIds: Record<string, string>
  layoutByWorktree: Record<string, TabGroupLayoutNode>
  createUnifiedTab: (
    worktreeId: string,
    contentType: TabContentType,
    init?: Partial<
      Pick<
        Tab,
        | 'id'
        | 'entityId'
        | 'executionHostId'
        | 'agentSessionAgent'
        | 'label'
        | 'generatedLabel'
        | 'quickCommandLabel'
        | 'customLabel'
        | 'color'
        | 'isPreview'
        | 'isPinned'
      > & {
        validatePlacement: (state: AppState) => void
        targetGroupId: string
        /** Creates the tab in a new split group instead; wins over targetGroupId. */
        split: TabSplitTarget
        /** Client-local unified tab id to insert after; an explicit targetGroupId still wins. */
        afterTabId: string
        activate: boolean
        /** false selects an activated tab without stamping its focus time (the group history still updates). */
        recordFocus: boolean
        recordInteraction: boolean
        /** With activate false: still the tab its pane shows, without becoming the active pane. */
        showInGroup: boolean
      }
    >
  ) => Tab
  createUnifiedTabInSplit: (
    worktreeId: string,
    contentType: TabContentType,
    target: Omit<TabSplitTarget, 'activate'>,
    init?: Partial<
      Pick<
        Tab,
        | 'id'
        | 'entityId'
        | 'executionHostId'
        | 'agentSessionAgent'
        | 'label'
        | 'generatedLabel'
        | 'quickCommandLabel'
        | 'customLabel'
        | 'color'
        | 'isPreview'
        | 'isPinned'
      > & {
        activate: boolean
        recordInteraction: boolean
      }
    >
  ) => Tab | null
  getTab: (tabId: string) => Tab | null
  getActiveTab: (worktreeId: string) => Tab | null
  findTabForEntityInGroup: (
    worktreeId: string,
    groupId: string,
    entityId: string,
    contentType?: TabContentType
  ) => Tab | null
  activateTab: (
    tabId: string,
    /** recordFocus false skips the focus-time stamp (not a user visit); the group history still updates. */
    opts?: { preservePreview?: boolean; worktreeId?: string; recordFocus?: boolean }
  ) => void
  closeUnifiedTabs: (tabIds: readonly string[]) => void
  closeUnifiedTab: (
    tabId: string,
    opts?: {
      /** Keep the worktree selected even if this empties it — for closes the user did not ask for. */
      preserveWorktreeSelection?: boolean
      recordInteraction?: boolean
      terminalRetirementHandled?: boolean
      /** Remove a duplicate view while another tab on the same host retains the conversation. */
      preserveAgentSession?: boolean
      /** closeFile/close-all already own content cleanup and reopen capture. */
      editorRetirementHandled?: boolean
      /** Whether main keeps an editor tab for reopen; absent, as the window's own list would. */
      recordClose?: 'user' | 'cleanup'
    }
  ) => { closedTabId: string; wasLastTab: boolean; worktreeId: string } | null
  reorderUnifiedTabs: (
    groupId: string,
    tabIds: string[],
    /** `layoutOwnerHandled`: the caller already asked main for this order, or main cannot take it. */
    opts?: {
      recordInteraction?: boolean
      projectedMoveTabId?: string
      layoutOwnerHandled?: boolean
    }
  ) => void
  setTabLabel: (tabId: string, label: string) => void
  setTabViewMode: (tabId: string, mode: 'terminal' | 'chat') => void
  /** Flip a tab between terminal and native-chat renderings; the live TerminalPane stays mounted. */
  toggleTabViewMode: (tabId: string) => void
  setTabCustomLabel: (
    tabId: string,
    label: string | null,
    opts?: { recordInteraction?: boolean }
  ) => void
  setUnifiedTabColor: (
    tabId: string,
    color: string | null,
    opts?: { recordInteraction?: boolean }
  ) => void
  /** `layoutOwnerHandled`: main already answered for this pin, or cannot take it; change this window only. */
  pinTab: (tabId: string, opts?: TabPinOptions) => void
  unpinTab: (tabId: string, opts?: TabPinOptions) => void
  closeOtherTabs: (tabId: string) => string[]
  closeTabsToRight: (tabId: string) => string[]
  closeTabsToLeft: (tabId: string) => string[]
  ensureWorktreeRootGroup: (
    worktreeId: string,
    orderSlot?: {
      tabId: string
      targetGroupId?: string
      precedingTabIds: readonly string[]
    }
  ) => string
  focusGroup: (worktreeId: string, groupId: string) => void
  closeEmptyGroup: (worktreeId: string, groupId: string) => boolean
  /** Shows or hides the worktree's floating panel, creating its group with a terminal on first use. */
  toggleWorktreeFloatingPanel: (worktreeId: string) => void
  /** Moves the panel's visible tab to a new split right of the active group and hides the panel. */
  moveWorktreeFloatingTabToSplit: (worktreeId: string) => boolean
  /** Moves a main-layout tab into the worktree's floating panel, creating the group, and shows it. */
  moveTabToWorktreeFloatingPanel: (worktreeId: string, tabId: string) => boolean
  /** Opens a terminal running `command` in the worktree's floating panel and shows it; its terminal tab id. */
  openTerminalInWorktreeFloatingPanel: (worktreeId: string, command: string) => string | null
  createEmptySplitGroup: (
    worktreeId: string,
    sourceGroupId: string,
    direction: TabSplitDirection,
    opts?: { activate?: boolean; landing?: boolean; floating?: true }
  ) => string | null
  moveUnifiedTabToGroup: (
    tabId: string,
    targetGroupId: string,
    opts?: {
      index?: number
      activate?: boolean
      recordInteraction?: boolean
      /** Only the floating panel's own move actions carry a tab across its boundary. */
      acrossFloatingPanel?: boolean
    }
  ) => boolean
  dropUnifiedTab: (
    tabId: string,
    target: {
      groupId: string
      index?: number
      splitDirection?: TabSplitDirection
    },
    /** Lets the floating panel's dock action drop its tab out into the main layout. */
    opts?: { acrossFloatingPanel?: boolean }
  ) => boolean
  setTabGroupSplitRatio: (worktreeId: string, nodePath: string, ratio: number) => void
  /** Selects the hovered tab while a drag is in flight; restored from the drag-start snapshot. */
  previewDragActiveTab: (args: {
    worktreeId: string
    groupId: string
    tabId: string | null
    activeGroupId: string
  }) => void
  restoreDragActivationSnapshot: (worktreeId: string, snapshot: TabDragActivationSnapshot) => void
  restoreSourceGroupActiveTabAfterDrop: (args: {
    worktreeId: string
    snapshot: TabDragActivationSnapshot
    sourceGroupId: string
    movedTabId: string
  }) => void
  reconcileWorktreeTabModel: (worktreeId: string) => {
    renderableTabCount: number
    activeRenderableTabId: string | null
  }
  /** Reconciles many workspaces through one store write instead of one per workspace. */
  reconcileWorktreeTabModels: (worktreeIds: readonly string[]) => void
  hydrateTabsSession: (
    session: WorkspaceSessionState,
    options?: WorkspaceSessionHydrationOptions
  ) => void
}

type TabsStateCreator = StateCreator<AppState, [], [], TabsSlice>
export type TabsSliceSet = Parameters<TabsStateCreator>[0]
export type TabsSliceGet = Parameters<TabsStateCreator>[1]
