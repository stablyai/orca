import type { SplitTerminalPaneDetail } from '@/constants/terminal'
import type { RendererTerminalSplitRequest } from '#shared/workspace-layout/terminal-topology/renderer-terminal-split-request'
import { requestBackgroundTerminalWorktreeMount } from '@/store/terminals/mounting/background-terminal-worktree-mount'
import { notifyEqualizedTerminalSplit } from '@/components/terminal-pane/layout/split/TerminalSplitNotice'
import {
  dispatchTerminalPaneSplitRequest,
  queueTerminalPaneSplitRequest
} from '@/components/terminal-pane/layout/split/terminal-pane-split-request-routing'
import { hasRegisteredRuntimeTerminalTab } from '@/runtime/hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'
import { activateTabAndFocusPane } from '@/lib/workspace/tabs/activate-tab-and-focus-pane'
import { useAppStore } from '../../../store/index'
import type { AppState } from '../../../store/types'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { resolveBrowserSessionTabTarget } from '../browser/browser-session-tab-target'
import { resolveWindowTabIdForHostTab } from '../session-tabs/host-session-tab-target'
import { revealWorkspaceSurface } from '@/lib/workspace/activation/workspace-surface-reveal'
import { CLOSE_WORKSPACE_BOARD_EVENT } from '@/components/sidebar/workspace-board/surface/useWorkspaceBoardPanel'
import { isBotPage } from '@/lib/bots/workspaces/bot-workspace'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { writeNativeChatViewMemory } from '@/components/native-chat/pane/ownership/native-chat-view-memory'
import { roomTab, roomTabIsElsewhere } from '@/lib/bot-group-catalog'
import { readBotGroupsOnHost } from '@/lib/bot-group-catalog-snapshot'
import { botGroupRoomOfRow } from '@/lib/bot-group-room-history'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { selectStartPageShown } from '@/store/slices/ui/start-page-state'
import {
  findTabByChatPaneKey,
  findTabByIdOrChatAlias,
  structuredAgentSessionIdOfTab
} from '#shared/agent-session/view/structured-agent-session-tab'
import { focusTerminalInitiatedTab } from '@/hooks/ipc-events/terminal/terminal-command-state'
import { getCachedUnifiedTerminalTabForWorktree } from '@/components/terminal-pane/controller/tab-state/terminal-unified-tab-lookup'
import { applyRuntimePaneTitle } from './terminal-pane-title-ipc-bridge'
import { isStructuredAgentSessionHostTabId } from '#shared/agent-session/view/structured-agent-session-host-tab-id'
import { LOCAL_STRUCTURED_SESSION_OWNER } from '@/runtime/native-chat/local-sessions/local-structured-session-owner'
import { endSidebarListKeyboardNavigation } from '@/lib/text-input/focus/editable-focus-preservation'
import { requestNativeChatComposerFocus } from '@/lib/text-input/focus/native-chat-composer-focus-intent'
import {
  recordWebSessionFocusIntent,
  resolveWebSessionVisibleTabId
} from '@/runtime/web-session-tabs-sync/navigation/web-session-focus-intent'

/** A launched chat's listing can trail its focus request; follow it then, unless the user picked a tab meanwhile. */
function focusChatWhenListed(worktreeId: string, hostTabId: string): void {
  // A just-created worktree is not known yet; its own activation reveals it.
  if (useAppStore.getState().getKnownWorktreeById(worktreeId)) {
    revealWorkspaceSurface(useAppStore.getState(), worktreeId)
  }
  // Read after the reveal, which can change the workspace's visible tab.
  const store = useAppStore.getState()
  const populated = (store.unifiedTabsByWorktree[worktreeId] ?? []).length > 0
  recordWebSessionFocusIntent(
    { environmentId: LOCAL_STRUCTURED_SESSION_OWNER },
    worktreeId,
    hostTabId,
    undefined,
    // An empty workspace is still provisioning; its Setup and first terminal tabs must not cancel this.
    populated ? resolveWebSessionVisibleTabId(store, worktreeId) : undefined
  )
}

/** The host's chat becomes its workspace's tab, now or once listed, while the window stays where it is. */
function selectChatInPlace(worktreeId: string, hostTabId: string, tab: Tab | undefined): void {
  const store = useAppStore.getState()
  if (!tab) {
    const populated = (store.unifiedTabsByWorktree[worktreeId] ?? []).length > 0
    recordWebSessionFocusIntent(
      { environmentId: LOCAL_STRUCTURED_SESSION_OWNER },
      worktreeId,
      hostTabId,
      undefined,
      // A new workspace's Setup tab may be drawn before its chat; only a pick in a drawn one cancels this.
      populated ? resolveWebSessionVisibleTabId(store, worktreeId) : undefined
    )
    return
  }
  store.focusGroup(worktreeId, tab.groupId)
  // The host's pick, not a user visit: recent-tab order stays the user's.
  store.activateTab(tab.id, { worktreeId, recordFocus: false })
  store.setActiveTabType('agent-session', worktreeId)
}

/** Asks the member's room for its newest posts, if that room is now in front in this window. */
function showLatestInFrontRoom(session: Parameters<typeof botGroupRoomOfRow>[1]): void {
  const room = botGroupRoomOfRow(readBotGroupsOnHost(LOCAL_EXECUTION_HOST_ID) ?? [], session)
  const state = useAppStore.getState()
  const tab = room && roomTab(state, room.group, room.roomId)
  if (tab && tab === selectFrontTab(state) && !roomTabIsElsewhere(room.group, tab.id)) {
    const viewTab = { tabId: tab.id, worktreeId: tab.worktreeId }
    writeNativeChatViewMemory(viewTab, 'bot-group-show-latest', {})
  }
}

type TerminalOwnershipEvidence = {
  owners: Set<string>
  ambiguous: boolean
}

function collectTerminalOwnershipEvidence(
  tabsByWorktree: AppState['tabsByWorktree'],
  unifiedTabsByWorktree: AppState['unifiedTabsByWorktree'],
  tabId: string
): TerminalOwnershipEvidence {
  const owners = new Set<string>()
  let ambiguous = false

  for (const [worktreeId, tabs] of Object.entries(tabsByWorktree ?? {})) {
    let matches = 0
    for (const tab of tabs) {
      if (tab.id === tabId) {
        matches += 1
      }
    }
    if (matches > 0) {
      owners.add(worktreeId)
      ambiguous ||= matches > 1
    }
  }

  for (const [worktreeId, tabs] of Object.entries(unifiedTabsByWorktree ?? {})) {
    let matches = 0
    for (const tab of tabs) {
      if (tab.contentType === 'terminal' && (tab.entityId === tabId || tab.id === tabId)) {
        matches += 1
      }
    }
    if (matches > 0) {
      owners.add(worktreeId)
      ambiguous ||= matches > 1
    }
  }

  return { owners, ambiguous }
}

function resolveSplitTargetWorktreeId(request: RendererTerminalSplitRequest): string | null {
  const state = useAppStore.getState()
  const evidence = collectTerminalOwnershipEvidence(
    state.tabsByWorktree,
    state.unifiedTabsByWorktree,
    request.tabId
  )
  if (evidence.ambiguous) {
    return null
  }
  if (request.worktreeId) {
    if (evidence.owners.has(request.worktreeId)) {
      return request.worktreeId
    }
    // A tab seen under another owner makes the hint stale; do not cross-route it.
    if (evidence.owners.size > 0) {
      return null
    }
    // Keep explicit host hints through startup hydration so bounded replay can wake the right workspace.
    return request.worktreeId
  }
  return evidence.owners.size === 1 ? [...evidence.owners][0]! : null
}

function routeRuntimeTerminalSplitRequest(request: RendererTerminalSplitRequest): void {
  const worktreeId = resolveSplitTargetWorktreeId(request)
  if (!worktreeId) {
    return
  }
  const detail: SplitTerminalPaneDetail = {
    tabId: request.tabId,
    worktreeId,
    paneRuntimeId: request.paneRuntimeId,
    direction: request.direction,
    command: request.command,
    ...(request.env ? { env: request.env } : {}),
    sourceLeafId: request.sourceLeafId,
    equalize: request.equalize,
    telemetrySource: request.telemetrySource,
    newLeafId: request.newLeafId,
    ...(request.activate === false ? { activate: false } : {})
  }
  if (hasRegisteredRuntimeTerminalTab(request.tabId, worktreeId)) {
    dispatchTerminalPaneSplitRequest(detail)
    return
  }
  queueTerminalPaneSplitRequest(detail)
  requestBackgroundTerminalWorktreeMount({ worktreeId, tabIds: [request.tabId] })
}

function dismissWorkspaceOverlays(): void {
  const { agentDashboardDrawerOpen, setAgentDashboardDrawerOpen } = useAppStore.getState()
  if (agentDashboardDrawerOpen) {
    setAgentDashboardDrawerOpen(false)
  }
  window.dispatchEvent(new CustomEvent(CLOSE_WORKSPACE_BOARD_EVENT))
}

export function registerTerminalUiRoutingIpcBridge(unsubs: (() => void)[]): void {
  unsubs.push(window.api.ui.onSplitTerminal(routeRuntimeTerminalSplitRequest))

  unsubs.push(
    window.api.ui.onRenameTerminal(({ tabId, title, recordInteraction }) => {
      useAppStore
        .getState()
        .setTabCustomTitle(tabId, title, recordInteraction === false ? { recordInteraction } : {})
    })
  )

  if (window.api.ui.onSetTabViewMode) {
    unsubs.push(
      window.api.ui.onSetTabViewMode(({ worktreeId, tabId, viewMode }) => {
        const store = useAppStore.getState()
        const terminalTabId = resolveWindowTabIdForHostTab(worktreeId, tabId)
        const unifiedTabId =
          getCachedUnifiedTerminalTabForWorktree(
            store.unifiedTabsByWorktree,
            worktreeId,
            terminalTabId
          )?.id ?? terminalTabId
        store.setTabViewMode(unifiedTabId, viewMode)
      })
    )
  }

  // Why: during an in-place renderer reload an older preload can linger; keep these listeners additive at that seam.
  if (window.api.ui.onTerminalSplitEqualized) {
    unsubs.push(window.api.ui.onTerminalSplitEqualized(notifyEqualizedTerminalSplit))
  }
  if (window.api.ui.onSetPaneTitle) {
    unsubs.push(window.api.ui.onSetPaneTitle(applyRuntimePaneTitle))
  }
  if (window.api.ui.onDismissWorkspaceOverlays) {
    unsubs.push(window.api.ui.onDismissWorkspaceOverlays(dismissWorkspaceOverlays))
  }

  unsubs.push(
    window.api.ui.onFocusTerminal(
      ({
        tabId,
        worktreeId,
        leafId,
        ackPaneKeyOnSuccess,
        flashFocusedPane,
        scrollToBottomIfOutputSinceLastView
      }) => {
        const store = useAppStore.getState()
        endSidebarListKeyboardNavigation()
        revealWorkspaceSurface(store, worktreeId)
        store.setActiveTab(tabId)
        if (ackPaneKeyOnSuccess || flashFocusedPane || scrollToBottomIfOutputSinceLastView) {
          activateTabAndFocusPane(tabId, leafId ?? null, {
            ...(ackPaneKeyOnSuccess ? { ackPaneKeyOnSuccess } : {}),
            ...(flashFocusedPane ? { flashFocusedPane: true } : {}),
            ...(scrollToBottomIfOutputSinceLastView
              ? { scrollToBottomIfOutputSinceLastView: true }
              : {})
          })
          return
        }
        focusTerminalInitiatedTab(tabId, leafId, worktreeId)
      }
    )
  )

  unsubs.push(
    window.api.ui.onFocusEditorTab((request) => {
      const { tabId, worktreeId, paneKey, userInitiated, inPlace } = request
      const localTabId = resolveWindowTabIdForHostTab(worktreeId, tabId)
      const store = useAppStore.getState()
      const tab = paneKey
        ? findTabByChatPaneKey(store.unifiedTabsByWorktree[worktreeId], paneKey)
        : findTabByIdOrChatAlias(store.unifiedTabsByWorktree[worktreeId], localTabId)
      if (inPlace && isStructuredAgentSessionHostTabId(tabId)) {
        selectChatInPlace(worktreeId, tabId, tab)
        return
      }
      const browserTarget = resolveBrowserSessionTabTarget(store, worktreeId, localTabId)
      // Courtesy completion reveals must not undo user navigation; explicit notification clicks may reveal before async activation updates the active ID.
      if (
        !userInitiated &&
        tab?.contentType === 'agent-session' &&
        (store.activeWorktreeId !== worktreeId || selectStartPageShown(store))
      ) {
        return
      }
      const chatSessionId =
        request.roomMemberSessionId ??
        (userInitiated && !tab ? structuredAgentSessionIdOfTab(tabId) : null)
      if (chatSessionId && (isBotGroupMemberSession(chatSessionId) || isBotPage(worktreeId))) {
        // A bot's thread or run chat, or a bot group member (whose group's folder is no bot's home),
        // opens the way Session History opens one.
        void import('@/lib/agent-session/open/activate-ai-vault-structured-session')
          .then(async ({ activateAiVaultStructuredSession }) => {
            const session = {
              structuredSession: { sessionId: chatSessionId, workspaceId: worktreeId }
            }
            // Only a notification click names the pane.
            if ((await activateAiVaultStructuredSession(session)) && paneKey) {
              showLatestInFrontRoom(session)
            }
          })
          .catch(() => {})
        return
      }
      if (!tab) {
        if (userInitiated && isStructuredAgentSessionHostTabId(tabId)) {
          focusChatWhenListed(worktreeId, tabId)
          return
        }
        if (browserTarget) {
          // Why: older/mobile fallback snapshots identify browser tabs by workspace id when no unified tab wrapper exists.
          revealWorkspaceSurface(store, worktreeId)
          store.setActiveBrowserTab(browserTarget.workspaceId)
          store.setActiveTabType('browser', worktreeId)
        }
        return
      }
      revealWorkspaceSurface(store, worktreeId)
      store.focusGroup(worktreeId, tab.groupId)
      store.activateTab(tab.id)
      if (tab.contentType === 'agent-session') {
        store.setActiveTabType('agent-session', worktreeId)
        if (userInitiated) {
          requestNativeChatComposerFocus(tab.id)
        }
      } else if (browserTarget) {
        // Why: browser tabs need their own active-page state, not the editor file activation path.
        store.setActiveBrowserTab(browserTarget.workspaceId)
        store.setActiveTabType('browser', worktreeId)
      } else {
        store.setActiveFile(tab.entityId)
        store.setActiveTabType('editor', worktreeId)
      }
    })
  )
}
