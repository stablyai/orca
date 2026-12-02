import { activateTabAndFocusPane } from '@/lib/workspace/tabs/activate-tab-and-focus-pane'
import { revealFloatingWorkspacePanel } from '@/components/floating-terminal/workspace/floating-workspace-panel-reveal'
import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { jumpToWorktreeFromSidebar } from '@/lib/workspace/activation/worktree-jump-navigation'
import { useAppStore } from '@/store/index'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import {
  getSettingsFocusedExecutionHostId,
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import type { AppState } from '@/store/types'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import { openFloatingActivityThread } from './activity-floating-thread-target'
import { beginActivitySurfaceReveal } from '@/lib/workspace/activation/activity-surface-reveal'

export type ActivityThreadOpen = {
  signal: AbortSignal
  composerSignal: AbortSignal
  release: () => void
}

// Use the scope filter’s focused-host fallback; local would misroute hostless runtime-owned workspaces.
function getActivityThreadExecutionHostId(
  thread: AgentPaneThread,
  defaultHostId: ExecutionHostId
): ExecutionHostId {
  return getWorktreeExecutionHostId(thread.worktree, thread.repo ?? undefined, defaultHostId)
}

type ActivityThreadWorkspaceCatalog = Pick<
  AppState,
  'worktreesByRepo' | 'detectedWorktreesByRepo' | 'folderWorkspaces' | 'floatingWorkspacePath'
> & { defaultHostId: ExecutionHostId }

function readActivityThreadWorkspaceCatalog(): ActivityThreadWorkspaceCatalog {
  const state = useAppStore.getState()
  return { ...state, defaultHostId: getSettingsFocusedExecutionHostId(state.settings) }
}

export function hasActivityThreadWorkspace(
  thread: AgentPaneThread,
  catalog: ActivityThreadWorkspaceCatalog = readActivityThreadWorkspaceCatalog()
): boolean {
  return Boolean(
    findKnownWorktreeById(
      catalog,
      thread.worktree.id,
      getActivityThreadExecutionHostId(thread, catalog.defaultHostId)
    )
  )
}

export function createActivityThreadActions({
  getMarkAllReadThreads,
  acknowledgeAgents,
  unacknowledgeAgents,
  setSelectedPaneKey
}: {
  /** Read current badge-coherent threads through a stable handler; Mark all read ignores search/scope so the badge reaches zero. */
  getMarkAllReadThreads: () => AgentPaneThread[]
  acknowledgeAgents: (paneKeys: string[], reads?: undefined, intent?: 'explicit') => void
  unacknowledgeAgents: (paneKeys: string[]) => void
  setSelectedPaneKey?: (paneKey: string | null) => void
}): {
  markThreadRead: (thread: AgentPaneThread) => void
  markThreadUnread: (thread: AgentPaneThread) => void
  markThreadsRead: (threads: readonly AgentPaneThread[]) => void
  markThreadsUnread: (threads: readonly AgentPaneThread[]) => void
  selectThread: (thread: AgentPaneThread, open?: ActivityThreadOpen) => void
  jumpToWorkspace: (thread: AgentPaneThread) => void
  markAllThreadsRead: () => void
} {
  const markThreadsRead = (threads: readonly AgentPaneThread[]): void => {
    acknowledgeAgents(
      threads.map((thread) => thread.paneKey),
      undefined,
      'explicit'
    )
  }

  const markThreadsUnread = (threads: readonly AgentPaneThread[]): void => {
    unacknowledgeAgents(threads.map((thread) => thread.paneKey))
  }

  const markThreadRead = (thread: AgentPaneThread): void => markThreadsRead([thread])

  const markThreadUnread = (thread: AgentPaneThread): void => markThreadsUnread([thread])

  const activateThreadTarget = (thread: AgentPaneThread, open?: ActivityThreadOpen): void => {
    const signal = open?.signal
    const isFloatingTerminal = thread.worktree.id === FLOATING_TERMINAL_WORKTREE_ID
    if (isFloatingTerminal && open) {
      openFloatingActivityThread(thread, open)
      return
    }
    const executionHostId = getActivityThreadExecutionHostId(
      thread,
      getSettingsFocusedExecutionHostId(useAppStore.getState().settings)
    )
    // Activate before probing residency: cold SSH tabs are revived/seeded here; probing first made remote row clicks no-ops (#16731).
    if (
      !isFloatingTerminal &&
      activateAndRevealWorkspace(thread.worktree.id, {
        executionHostId,
        revealInSidebar: false,
        clearSidebarFilters: false
      }) === false
    ) {
      return
    }
    if (signal?.aborted) {
      return
    }
    if (
      activateStructuredAgentSessionTab({
        worktreeId: thread.worktree.id,
        tabId: thread.tab.id,
        ...(open ? { signal: open.signal, composerSignal: open.composerSignal } : {})
      })
    ) {
      if (isFloatingTerminal) {
        revealFloatingWorkspacePanel(useAppStore.getState())
      }
      return
    }
    // Read post-activation: the tab this thread points at may have only just been revived.
    const activated = useAppStore.getState()
    const liveTabs = activated.tabsByWorktree[thread.worktree.id] ?? []
    if (!liveTabs.some((tab) => tab.id === thread.tab.id)) {
      // Retained threads may outlive their tab; keep the workspace activated without focusing an unrelated sibling.
      return
    }
    // Floating tabs have no catalog workspace; reveal their panel without changing the main workspace.
    if (isFloatingTerminal) {
      revealFloatingWorkspacePanel(activated)
    }
    activated.setActiveTabType('terminal', thread.worktree.id)
    if (signal?.aborted) {
      return
    }
    const parsed = parsePaneKey(thread.paneKey)
    activateTabAndFocusPane(
      thread.tab.id,
      parsed && parsed.tabId === thread.tab.id ? parsed.leafId : null,
      {
        flashFocusedPane: true,
        scrollToBottomIfOutputSinceLastView: true,
        ...(signal ? { signal, worktreeId: thread.worktree.id } : {})
      }
    )
  }

  const selectThread = (thread: AgentPaneThread, open?: ActivityThreadOpen): void => {
    const signal = open?.signal
    if (signal?.aborted) {
      return
    }
    setSelectedPaneKey?.(thread.paneKey)
    if (!signal?.aborted) {
      if (!open || thread.worktree.id === FLOATING_TERMINAL_WORKTREE_ID) {
        activateThreadTarget(thread, open)
        return
      }
      const reveal = beginActivitySurfaceReveal(thread.worktree.id, thread.tab.id, open.signal)
      try {
        activateThreadTarget(thread, {
          ...open,
          signal: reveal.signal,
          composerSignal: AbortSignal.any([reveal.signal, open.composerSignal])
        })
      } finally {
        reveal.commit()
      }
    }
  }

  const jumpToWorkspace = (thread: AgentPaneThread): void => {
    const catalog = readActivityThreadWorkspaceCatalog()
    if (!hasActivityThreadWorkspace(thread, catalog)) {
      return
    }
    markThreadRead(thread)
    jumpToWorktreeFromSidebar(thread.worktree.id, {
      executionHostId: getActivityThreadExecutionHostId(thread, catalog.defaultHostId)
    })
  }

  const markAllThreadsRead = (): void => {
    const unreadKeys = getMarkAllReadThreads()
      .filter((t) => t.unread)
      .map((t) => t.paneKey)
    if (unreadKeys.length === 0) {
      return
    }
    acknowledgeAgents(unreadKeys, undefined, 'explicit')
  }

  return {
    markThreadRead,
    markThreadUnread,
    markThreadsRead,
    markThreadsUnread,
    selectThread,
    jumpToWorkspace,
    markAllThreadsRead
  }
}
