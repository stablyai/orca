import { toast } from 'sonner'
import type { ActivityAgentTarget } from '#shared/agent-status/presentation/activity-agent-target'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { cancelPendingChatOpen } from '@/lib/agent-session/open/chat-open-intent'
import { openAiVaultSessionLazily } from '@/lib/agent-session/open/open-ai-vault-session-lazily'
import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { activateAndRevealWorkspaceWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import { activateTabAndFocusPane } from '@/lib/workspace/tabs/activate-tab-and-focus-pane'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { worktreeCatalogConfirmsAbsence } from '@/store/slices/worktrees/listing/worktree-catalog-absence'
import { revealFloatingWorkspacePanel } from '@/store/workspaces/floating/floating-workspace-panel-reveal'

/** The Activity window draws no agent: the window that does comes forward and opens it. */
export function openAgentInItsWindow(target: ActivityAgentTarget): void {
  void window.api.activityWindow
    ?.openAgent(target)
    .catch((error: unknown) => {
      console.error('[activity] could not open the agent in its window', error)
      return false
    })
    .then((opened) => {
      if (!opened) {
        toast.error(translate('activityInbox.openAgentFailed', 'Could not open this agent'))
      }
    })
}

/** Nothing can be drawn without the workspace, even when the agent's tab outlived it. */
function reportMissingAgentWorkspace(worktreeId: string, executionHostId: ExecutionHostId): void {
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
        reportMissingAgentWorkspace(worktreeId, executionHostId)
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
  // Read post-activation: the tab this row points at may have only just been revived.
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
