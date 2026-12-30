import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  selectWorktreesByRepo,
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces
} from '@/store/workspaces/catalog/workspace-record-fields'
import { activateTabAndFocusPane } from '@/lib/workspace/tabs/activate-tab-and-focus-pane'
import { revealFloatingWorkspacePanel } from '@/store/workspaces/floating/floating-workspace-panel-reveal'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { openAiVaultSessionLazily } from '@/lib/agent-session/open/open-ai-vault-session-lazily'
import { cancelPendingChatOpen } from '@/lib/agent-session/open/chat-open-intent'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { activateAndRevealWorkspaceWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import { jumpToWorktreeFromSidebar } from '@/lib/workspace/activation/worktree-jump-navigation'
import { useAppStore } from '@/store/index'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import {
  getSettingsFocusedExecutionHostId,
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { chatPaneKeySessionId } from '../../../../../shared/agent-session/view/chat-pane-address'
import { worktreeCatalogConfirmsAbsence } from '@/store/slices/worktrees/listing/worktree-catalog-absence'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import type { AppState } from '@/store/types'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import type { ActivityAgentTarget } from '#shared/window-ownership/activity-agent-target'
import { isActivityWindow } from '@/lib/workspace/ownership/window-ownership-client'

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
> &
  Partial<Pick<AppState, 'repos' | 'projectGroups'>> & { defaultHostId: ExecutionHostId }

function readActivityThreadWorkspaceCatalog(): ActivityThreadWorkspaceCatalog {
  const state = useAppStore.getState()
  return {
    repos: state.repos,
    projectGroups: state.projectGroups,
    worktreesByRepo: selectWorktreesByRepo(state),
    detectedWorktreesByRepo: selectDetectedWorktreesByRepo(state),
    folderWorkspaces: selectFolderWorkspaces(state),
    floatingWorkspacePath: state.floatingWorkspacePath,
    defaultHostId: getSettingsFocusedExecutionHostId(state.settings)
  }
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

/** Nothing can be drawn without the workspace, even when the thread's tab outlived it. */
/** An Activity click that waited for session restore and gave up, so the focused window is not left silent. */
export function reportActivityAgentStillRestoring(): void {
  toast.info(
    translate(
      'activity.agentOpen.stillRestoring',
      'Workspaces are still restoring. Click the agent again in a moment.'
    )
  )
}

function reportMissingThreadWorkspace(worktreeId: string, executionHostId: ExecutionHostId): void {
  toast.error(
    worktreeCatalogConfirmsAbsence(useAppStore.getState(), worktreeId, executionHostId)
      ? translate(
          'auto.lib.activateAiVaultStructuredSession.worktreeDeleted',
          'The worktree was deleted.'
        )
      : translate(
          'auto.components.automations.AutomationsPage.e1bf9b1512',
          'Workspace is not available.'
        )
  )
}

function activityAgentTarget(thread: AgentPaneThread): ActivityAgentTarget {
  return {
    worktreeId: thread.worktree.id,
    executionHostId: getActivityThreadExecutionHostId(
      thread,
      getSettingsFocusedExecutionHostId(useAppStore.getState().settings)
    ),
    tabId: thread.tab.id,
    paneKey: thread.paneKey
  }
}

export function openActivityAgent({
  worktreeId,
  executionHostId,
  tabId,
  paneKey
}: ActivityAgentTarget): ExecutionHostId | undefined {
  // A chat still opening from an earlier row must not take focus from this one, even one already shown.
  cancelPendingChatOpen()
  cancelPendingBotThreadOpen()
  const isFloatingTerminal = worktreeId === FLOATING_TERMINAL_WORKTREE_ID
  const chatSessionId = chatPaneKeySessionId(paneKey)
  // Activate before probing residency: cold SSH tabs are revived/seeded here; probing first made remote row clicks no-ops (#16731).
  if (!isFloatingTerminal) {
    const outcome = activateAndRevealWorkspaceWithOutcome(worktreeId, {
      executionHostId,
      revealInSidebar: false,
      clearSidebarFilters: false,
      // A chat row's surface is its chat: a terminal seeded into an empty workspace would supersede its open.
      ...(chatSessionId ? { providesInitialSurface: true } : {})
    })
    if ('refused' in outcome) {
      if (outcome.refused.reason === 'workspace-missing') {
        reportMissingThreadWorkspace(worktreeId, executionHostId)
      }
      return
    }
  }
  if (
    activateStructuredAgentSessionTab({
      worktreeId,
      tabId,
      sessionId: chatSessionId ?? undefined,
      target: chatSessionId
        ? (structuredAgentSessionTargetForHost(executionHostId) ?? undefined)
        : undefined,
      flashPane: true
    })
  ) {
    if (isFloatingTerminal) {
      revealFloatingWorkspacePanel(useAppStore.getState())
      return
    }
    const owner = useAppStore.getState().activeWorkspaceExecutionHostId
    if (owner !== executionHostId) {
      return
    }
    return owner
  }
  // Read post-activation: the tab this thread points at may have only just been revived.
  const activated = useAppStore.getState()
  const liveTabs = activated.tabsByWorktree[worktreeId] ?? []
  if (!liveTabs.some((tab) => tab.id === tabId)) {
    // A chat with no tab here (a bot's background run, a closed chat) opens as its history row does.
    if (chatSessionId && !isFloatingTerminal) {
      // Opening a tabless chat is rare; its opener stays out of the sidebar's startup code.
      openAiVaultSessionLazily({
        structuredSession: { workspaceId: worktreeId, sessionId: chatSessionId },
        executionHostId
      }).catch((error: unknown) => {
        console.error('[activity] tabless chat open failed', error)
      })
    }
    // Retained threads may outlive their tab; keep the workspace activated without focusing an unrelated sibling.
    return
  }
  // Floating tabs have no catalog workspace; reveal their panel without changing the main workspace.
  if (isFloatingTerminal) {
    revealFloatingWorkspacePanel(activated)
  }
  activated.setActiveTabType('terminal', worktreeId)
  const parsed = parsePaneKey(paneKey)
  activateTabAndFocusPane(tabId, parsed && parsed.tabId === tabId ? parsed.leafId : null, {
    flashFocusedPane: true,
    scrollToBottomIfOutputSinceLastView: true
  })
  return undefined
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
  selectThread: (thread: AgentPaneThread) => ExecutionHostId | undefined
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

  const selectThread = (thread: AgentPaneThread): ExecutionHostId | undefined => {
    setSelectedPaneKey?.(thread.paneKey)
    const target = activityAgentTarget(thread)
    const activityWindow = window.api.activityWindow
    if (isActivityWindow() && activityWindow) {
      void activityWindow
        .openAgent(target)
        .catch((error: unknown) => {
          console.error('[activity] could not open the agent in its window', error)
          return false
        })
        .then((opened) => {
          if (!opened) {
            toast.error(translate('activityInbox.openAgentFailed', 'Could not open this agent'))
          }
        })
      return undefined
    }
    return openActivityAgent(target)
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
