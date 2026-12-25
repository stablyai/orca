import { useCallback, useEffect } from 'react'
import {
  nativeChatLaunchAgentForLeaf,
  nativeChatLeafOwnsTabWideEvidence,
  resolveNativeChatLeafRoute
} from '@/lib/agent-session/tab-identity/native-chat-leaf-routing'
import { canContinueAgentSessionInNewSession } from '../session-continuation/terminal-agent-session-continuation'
import type { TerminalPaneMobileController } from '../controller/use-terminal-pane-mobile-actions'
import { shallow } from '@/store/shallow'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import {
  canPaneOfferAgentId,
  resolvePaneAgentSessionId
} from '../../../lib/agent-session/identity/pane-agent-session-id'
import { canOwnerResolveSleepingAgentId } from '../../../lib/agent-session/identity/sleeping-agent-id-owner'
import { useAppStore } from '@/store/index'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  canPaneOfferResumeInNewChat,
  resolvePaneResumeInNewChatOffer
} from '../../tab-bar/session-actions/tab-session-history-switch'
import { resolveCliChatResumeSource } from '../../tab-bar/session-actions/cli-chat-resume-source'
import { runCliChatResume } from '../../tab-bar/session-actions/cli-chat-resume-run'

export function useTerminalPaneChatProjection({
  applyNativeChatLeafRoute,
  canToggleChatForLeaf,
  chatLeafId,
  contextMenu,
  contextMenuLeafId,
  effectiveChatViewMode,
  getContextMenuLeafId,
  getNativeChatLeafIds,
  getTabWideAgentHintLeafId,
  isChatEligibleForLeaf,
  isChatViewMode,
  toggleNativeChatForLeaf,
  paneTransportsRef,
  resolveTitleAgentForLeaf,
  tabId,
  tabAgentTypeByLeaf,
  terminalTab,
  worktreeId,
  activePane,
  managedPanes
}: Pick<
  TerminalPaneMobileController,
  | 'applyNativeChatLeafRoute'
  | 'canToggleChatForLeaf'
  | 'chatLeafId'
  | 'contextMenu'
  | 'contextMenuLeafId'
  | 'effectiveChatViewMode'
  | 'getContextMenuLeafId'
  | 'getNativeChatLeafIds'
  | 'getTabWideAgentHintLeafId'
  | 'isChatEligibleForLeaf'
  | 'isChatViewMode'
  | 'toggleNativeChatForLeaf'
  | 'paneTransportsRef'
  | 'resolveTitleAgentForLeaf'
  | 'tabId'
  | 'tabAgentTypeByLeaf'
  | 'terminalTab'
  | 'worktreeId'
> & {
  activePane:
    | ReturnType<
        NonNullable<TerminalPaneMobileController['managerRef']['current']>['getActivePane']
      >
    | undefined
  managedPanes: ReturnType<
    NonNullable<TerminalPaneMobileController['managerRef']['current']>['getPanes']
  >
}) {
  const chatLeafStillMounted = chatLeafId
    ? managedPanes.some((pane) => pane.leafId === chatLeafId)
    : false
  useEffect(() => {
    // Wait for a chat in the incoming tree to mount before inferring an exit.
    if (
      isChatViewMode &&
      chatLeafId &&
      !chatLeafStillMounted &&
      getNativeChatLeafIds().includes(chatLeafId)
    ) {
      return
    }
    const activeLeafId = activePane?.leafId ?? null
    applyNativeChatLeafRoute(
      resolveNativeChatLeafRoute({
        isChatViewMode,
        chatLeafId,
        activeLeafId,
        chatLeafStillMounted,
        activeLeafIsEligible: isChatEligibleForLeaf(activeLeafId)
      })
    )
  }, [
    isChatViewMode,
    chatLeafId,
    activePane?.leafId,
    chatLeafStillMounted,
    getNativeChatLeafIds,
    applyNativeChatLeafRoute,
    isChatEligibleForLeaf
  ])
  const chatPane =
    isChatViewMode && chatLeafId
      ? (managedPanes.find((pane) => pane.leafId === chatLeafId) ?? null)
      : null
  const chatPanePtyId = chatPane
    ? (paneTransportsRef.current.get(chatPane.id)?.getPtyId() ?? null)
    : null
  const chatPaneResolvedAgent = chatPane ? resolveTitleAgentForLeaf(chatPane.leafId) : null
  const chatPaneLaunchAgent = nativeChatLaunchAgentForLeaf({
    launchAgent: terminalTab?.launchAgent,
    launchAgentLeafId: getTabWideAgentHintLeafId(),
    leafId: chatPane?.leafId ?? null,
    leafIds: getNativeChatLeafIds()
  })
  const chatPaneOwnsTabWideLaunchDraft = nativeChatLeafOwnsTabWideEvidence({
    ownerLeafId: getTabWideAgentHintLeafId(),
    leafId: chatPane?.leafId ?? null,
    leafIds: getNativeChatLeafIds()
  })
  const activePaneIsChatLeaf = Boolean(
    isChatViewMode && activePane?.leafId && activePane.leafId === chatLeafId
  )
  const resolveAgentForLeaf = (leafId: string | null): string | null => {
    const detectedAgent = leafId ? (tabAgentTypeByLeaf[leafId] ?? null) : null
    if (detectedAgent) {
      return detectedAgent
    }
    return (
      nativeChatLaunchAgentForLeaf({
        launchAgent: terminalTab?.launchAgent,
        launchAgentLeafId: getTabWideAgentHintLeafId(),
        leafId,
        leafIds: getNativeChatLeafIds()
      }) ?? resolveTitleAgentForLeaf(leafId)
    )
  }
  const activeAgentId = resolveAgentForLeaf(activePane?.leafId ?? null)
  const activePaneCanContinueInNewSession = canContinueAgentSessionInNewSession(activeAgentId)
  const contextMenuCanContinueInNewSession = canContinueAgentSessionInNewSession(
    resolveAgentForLeaf(contextMenuLeafId)
  )
  // The menu switcher gates on the leaf it opened over, so mixed splits show it only where chat can render.
  const contextMenuCanToggleChat = canToggleChatForLeaf(contextMenuLeafId)
  const activeLeafId = activePane?.leafId ?? null
  // One subscription for both reads keeps the pane inside its store listener budget.
  const {
    menuAgentSessionId,
    menuAgentIdAvailable,
    activePaneCanResumeInChat,
    contextMenuCanResumeInChat
  } = useAppStoreWithHostStatuses(
    (state, statuses) => ({
      menuAgentSessionId:
        contextMenu.open && contextMenuLeafId
          ? resolvePaneAgentSessionId(state, makePaneKey(tabId, contextMenuLeafId))
          : null,
      menuAgentIdAvailable:
        contextMenu.open &&
        contextMenuLeafId !== null &&
        canPaneOfferAgentId(state, makePaneKey(tabId, contextMenuLeafId), () =>
          canOwnerResolveSleepingAgentId(state, statuses, worktreeId)
        ),
      // Cheap stand-in for the tab menu's gate, on this pane's own conversation; the click looks it up.
      activePaneCanResumeInChat:
        !activePaneIsChatLeaf &&
        activeLeafId !== null &&
        canPaneOfferResumeInNewChat(state, statuses, {
          worktreeId,
          paneKey: makePaneKey(tabId, activeLeafId)
        }),
      // Adopting-only agents (e.g. agy) cannot toggle in place, so the menu falls back to resuming in a new chat.
      contextMenuCanResumeInChat:
        contextMenu.open &&
        !contextMenuCanToggleChat &&
        contextMenuLeafId !== null &&
        resolvePaneResumeInNewChatOffer(state, statuses, {
          worktreeId,
          paneKey: makePaneKey(tabId, contextMenuLeafId)
        }) === 'available'
    }),
    shallow
  )
  const menuAgent = resolveAgentForLeaf(contextMenuLeafId)
  // Only a Claude or Codex conversation this pane already holds can move to another host.
  const menuChatMovePaneKey =
    contextMenuLeafId !== null &&
    menuAgentSessionId !== null &&
    (menuAgent === 'claude' || menuAgent === 'codex')
      ? makePaneKey(tabId, contextMenuLeafId)
      : null
  const contextMenuIsChatView = effectiveChatViewMode && contextMenuLeafId === chatLeafId
  const handleContextMenuToggleNativeChat = useCallback(() => {
    const leafId = getContextMenuLeafId()
    if (!leafId) {
      return
    }
    toggleNativeChatForLeaf(leafId)
  }, [getContextMenuLeafId, toggleNativeChatForLeaf])
  const handleContextMenuResumeInChat = useCallback(() => {
    const leafId = getContextMenuLeafId()
    if (!leafId) {
      return
    }
    const source = resolveCliChatResumeSource(useAppStore.getState(), readRuntimeStatuses(), {
      tab: { id: tabId, worktreeId },
      paneKey: makePaneKey(tabId, leafId)
    })
    if (source) {
      void runCliChatResume(source, true)
    }
  }, [getContextMenuLeafId, tabId, worktreeId])
  return {
    menuAgentSessionId,
    menuAgentIdAvailable,
    menuChatMovePaneKey,
    chatLeafStillMounted,
    chatPane,
    chatPanePtyId,
    chatPaneResolvedAgent,
    chatPaneLaunchAgent,
    chatPaneOwnsTabWideLaunchDraft,
    activePaneIsChatLeaf,
    activeAgentId,
    resolveAgentForLeaf,
    activePaneCanContinueInNewSession,
    contextMenuCanContinueInNewSession,
    activePaneCanResumeInChat,
    contextMenuCanToggleChat,
    contextMenuIsChatView,
    handleContextMenuToggleNativeChat,
    contextMenuCanResumeInChat,
    handleContextMenuResumeInChat
  }
}
