import type { StateCreator } from 'zustand'
import type { StoredAgentAttentionUnread } from '@/attention/agent-attention-contract'
import type { AgentAttentionUnreadWrite } from '@/attention/agent-attention-policy'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { NotificationWorkspaceOwner } from '../../../../../shared/notifications/notification-source'
import type { HostScopedWorktreeKey } from '../../../../../shared/worktree/host-qualified-identity'
import type { AppState } from '../../types'

export type WorkspaceAttentionSet = Parameters<StateCreator<AppState>>[0]
export type WorkspaceAttentionGet = Parameters<StateCreator<AppState>>[1]

/** sessionId: the chat a structured tab shows, whose markers sit under its conversation address. */
export type OnScreenAttentionTarget = {
  worktreeId: string | null
  tabId: string
  sessionId?: string
}

/** What a visible, focused window shows: its workspaces (main and floating) and their tabs. */
export type OnScreenAttention = {
  workspaceIds: readonly string[]
  targets: readonly OnScreenAttentionTarget[]
}

export type TerminalPaneAttentionTarget = {
  worktreeId: string
  tabId: string
  paneKey: string
  workspaceOwner?: NotificationWorkspaceOwner
}

/** The unread records and every transition on them; in-`set()` ones live in `subject-attention-transitions.ts`. */
export type WorkspaceAttentionSlice = {
  /** Tab marker, keyed by terminal tab id or a structured chat's unified tab id. Renderer-local. */
  unreadTerminalTabs: Record<string, StoredAgentAttentionUnread>
  /** Agent completion awaiting acknowledgement, keyed by pane key. Renderer-local. */
  unreadAgentCompletionPanes: Record<string, StoredAgentAttentionUnread>
  /** A BEL arrived from a pane's PTY, mounted or parked. */
  markTerminalBell: (target: TerminalPaneAttentionTarget) => void
  /** An admitted, unviewed agent completion or prompt (terminal or structured chat). */
  markAgentAttentionUnread: (write: AgentAttentionUnreadWrite) => void
  /** Tab menu "Mark as unread" / "Mark as read". A marked tab on screen stays unread until the user returns to it. */
  setTabUnreadByUser: (
    target: OnScreenAttentionTarget & { worktreeId: string },
    isUnread: boolean
  ) => void
  /** Read all markers of tabs shown in a focused, present window. screenArrived includes tab/workspace/host/focus changes and settles flags even without removed markers. returnedTabIds: the tabs just shown or focused, whose own Mark as unread this reads too. */
  readOnScreenAttention: (
    screen: OnScreenAttention,
    options: {
      screenArrived: boolean
      returnedTabIds?: ReadonlySet<string>
      markersRead?: boolean
    }
  ) => void
  /**
   * Host-qualified workspaces whose persisted flag this renderer's markers raised (the flag was down when the
   * marker arrived). Only these lower when their last marker goes; a flag the user, a peer or a
   * previous session raised waits for a visit or Mark as read. Renderer-local, so a restart
   * starts empty and never lowers a flag it cannot explain.
   */
  workspaceUnreadRaisedByMarkers: Partial<Record<HostScopedWorktreeKey, true>>
  /** Host-qualified workspaces the user marked unread this session. Renderer-local. */
  workspacesMarkedUnreadByUser: Partial<Record<HostScopedWorktreeKey, true>>
  /** Sidebar "Mark as read" (also removes every marker and reads every agent in the workspace) / "Mark as unread". */
  setWorkspaceUnreadByUser: (
    worktreeId: string,
    isUnread: boolean,
    executionHostId: ExecutionHostId
  ) => void
}
