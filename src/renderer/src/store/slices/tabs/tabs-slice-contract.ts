import type { AppState } from '../../types'
import type {
  Tab,
  TabContentType,
  TabGroup,
  TabGroupLayoutNode
} from '#shared/workspace-layout/tab-groups/tab-types'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { WorkspaceSessionHydrationOptions } from '@/lib/workspace/persistence/workspace-session-hydration-keys'
import type { TabLabelUpdate } from './tab-group-state'

export type TabPinOptions = { recordInteraction?: boolean; layoutOwnerHandled?: boolean }

export type TabSplitDirection = 'left' | 'right' | 'up' | 'down'

/** A new group beside `sourceGroupId`, created in the same update as the tab that fills it. */
/** `placementFixed`: the caller already chose the pane, so automatic placement never moves the tab. */
export type TabPlacement = { placementFixed?: boolean }

export type TabSplitTarget = {
  sourceGroupId: string
  splitDirection: TabSplitDirection
  /** false leaves the worktree's active group where it was. */
  activate?: boolean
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
        /** This call's placement is already decided — replay of a layout that existed, or an
         *  explicit drop target. Never redirect it beside a lone pane. */
        placementFixed: boolean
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
    /** Explicit true stamps a workspace visit, false updates selection only. Omit to deduplicate repeated tab focus. */
    opts?: {
      preservePreview?: boolean
      worktreeId?: string
      recordFocus?: boolean
      /** Also does what `keepReopenedTab` does, in the same write. */
      keepHere?: boolean
    }
  ) => void
  /** Opened again while no server frame draws it: this window's own from here on. */
  keepReopenedTab: (tabId: string, worktreeId: string) => void
  closeUnifiedTabs: (tabIds: readonly string[], opts?: { pinConfirmed?: boolean }) => void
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
      /** Whether an editor tab (kept by main) or a chat (kept by this window) can be reopened.
       *  Absent: an editor as the window's own list would, a chat never. */
      recordClose?: 'user' | 'cleanup'
      /** User confirmed Don't Save; force-retire any host-held unsaved draft for mirrored editor tabs. */
      discardUnsavedDraft?: boolean
      /** The close passed the pin guard, so a remote host need not refuse the pin. */
      pinConfirmed?: boolean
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
      /** The group's workspace; without it only this window's own workspaces are searched. */
      worktreeId?: string
    }
  ) => void
  setTabLabel: (tabId: string, label: string) => void
  setTabLabels: (updates: readonly TabLabelUpdate[]) => void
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
    },
    /** A fresh id instead of the root id, which a tab window may hold while this window has no group. */
    options?: { freshId?: boolean }
  ) => string
  focusGroup: (worktreeId: string, groupId: string) => void
  closeEmptyGroup: (worktreeId: string, groupId: string) => boolean
  createEmptySplitGroup: (
    worktreeId: string,
    sourceGroupId: string,
    direction: TabSplitDirection,
    opts?: { activate?: boolean; landing?: boolean; recordInteraction?: boolean }
  ) => string | null
  moveUnifiedTabToGroup: (
    tabId: string,
    targetGroupId: string,
    opts?: { index?: number; activate?: boolean; recordInteraction?: boolean }
  ) => boolean
  dropUnifiedTab: (
    tabId: string,
    target: {
      worktreeId?: string
      groupId: string
      index?: number
      splitDirection?: TabSplitDirection
    }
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
  hydrateTabsSession: (
    session: WorkspaceSessionState,
    options?: WorkspaceSessionHydrationOptions
  ) => void
}
