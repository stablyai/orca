import { resolveTerminalPaneAppearance } from '../appearance/resolve-terminal-pane-appearance'
import { useForcedColorsPalette } from '@/hooks/theme/use-forced-colors-palette'
import { useSshReconnectErrorOwnership } from '../errors/use-ssh-reconnect-error-ownership'
import { useTerminalPaneChatProjection } from '../chat/use-terminal-pane-chat-projection'

import { agentLaunchPaneOutcomeForLeaf } from '../launch-outcome/agent-launch-pane-notice-text'
import { terminalErrorForPane } from '../errors/terminal-error-accumulation'
import { readClaudePinnedLaunchErrorCode } from '../../../../../shared/claude/claude-pinned-launch-error'

import type { TerminalPaneMobileController } from './use-terminal-pane-mobile-actions'

export function useTerminalPaneProjection(controller: TerminalPaneMobileController) {
  const {
    applyNativeChatLeafRoute,
    canToggleChatForLeaf,
    chatLeafId,
    contextMenu,
    contextMenuLeafId,
    effectiveChatViewMode,
    getContextMenuLeafId,
    getNativeChatLeafIds,
    getTabWideAgentHintLeafId,
    isActive,
    isChatEligibleForLeaf,
    isChatViewMode,
    isVisible,
    terminalManager,
    toggleNativeChatForLeaf,
    paneTitles,
    paneTransportsRef,
    resolveTitleAgentForLeaf,
    setTerminalError,
    setTerminalErrorsByPaneId,
    settings,
    shouldMeasureHiddenStartup,
    tabId,
    sshReconnectOwnsTerminalErrors,
    systemPrefersDark,
    tabAgentTypeByLeaf,
    terminalError,
    terminalErrorsByPaneId,
    terminalTab,
    worktreeId
  } = controller
  // Why: the pane title's surface follows forced colors, so a toggle must re-render it.
  const forcedColors = useForcedColorsPalette()

  const {
    effectiveAppearance,
    terminalBackground,
    titleUsesLightSurface,
    paneTitleBackground,
    terminalContentVisible,
    hiddenStartupStyle,
    terminalContainerStyle
  } = resolveTerminalPaneAppearance({
    isVisible,
    settings,
    shouldMeasureHiddenStartup,
    systemPrefersDark,
    forcedColors
  })
  const activePane = terminalManager?.getActivePane()
  const managedPanes = terminalManager?.getPanes() ?? []
  const activePaneRuntimeEnvironmentId = activePane
    ? (paneTransportsRef.current.get(activePane.id)?.getRuntimeEnvironmentId?.() ?? null)
    : undefined
  const showSshReconnectOverlay = isActive && isVisible && sshReconnectOwnsTerminalErrors

  useSshReconnectErrorOwnership({
    setTerminalError,
    setTerminalErrorsByPaneId,
    sshReconnectOwnsTerminalErrors
  })
  const visibleTerminalError = terminalErrorForPane(
    terminalError,
    terminalErrorsByPaneId,
    activePane?.id ?? null
  )
  // Why: an account refusal's own popup offers the fix; the launch notice would cover it.
  const visibleLaunchRefusal =
    visibleTerminalError && readClaudePinnedLaunchErrorCode(visibleTerminalError.error)
      ? null
      : agentLaunchPaneOutcomeForLeaf(terminalTab, activePane?.leafId)
  const menuPaneHasCustomTitle =
    contextMenu.menuPaneId !== null && Boolean(paneTitles[contextMenu.menuPaneId])

  const {
    menuAgentSessionId,
    menuAgentIdAvailable,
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
  } = useTerminalPaneChatProjection({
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
  })
  return {
    effectiveAppearance,
    terminalBackground,
    titleUsesLightSurface,
    paneTitleBackground,
    terminalContentVisible,
    hiddenStartupStyle,
    terminalContainerStyle,
    activePane,
    activePaneRuntimeEnvironmentId,
    managedPanes,
    showSshReconnectOverlay,
    visibleLaunchRefusal,
    visibleTerminalError,
    menuPaneHasCustomTitle,
    menuAgentIds: { sessionId: menuAgentSessionId, agentIdAvailable: menuAgentIdAvailable },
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

export type TerminalPaneProjectionController = TerminalPaneMobileController &
  ReturnType<typeof useTerminalPaneProjection>
