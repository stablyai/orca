import { resolveTerminalPaneAppearance } from '../appearance/resolve-terminal-pane-appearance'
import { useForcedColorsPalette } from '@/hooks/theme/use-forced-colors-palette'
import { useSshReconnectErrorOwnership } from '../errors/use-ssh-reconnect-error-ownership'
import { useTerminalPaneChatProjection } from '../chat/use-terminal-pane-chat-projection'

import { agentLaunchPaneOutcomeForLeaf } from '@/lib/agent-session/launch/failure/agent-launch-pane-notice-text'
import { terminalErrorForPane } from '../errors/terminal-error-accumulation'
import { readClaudePinnedLaunchErrorCode } from '../../../../../shared/claude/claude-pinned-launch-error'

import type { TerminalPaneGroups } from './terminal-pane-groups'

export function useTerminalPaneProjection({
  tabSurface,
  paneHost,
  sshReconnect,
  errors,
  savedTab,
  chat,
  config,
  launch,
  preferences,
  mount,
  paneMenu
}: Pick<
  TerminalPaneGroups,
  | 'tabSurface'
  | 'paneHost'
  | 'sshReconnect'
  | 'errors'
  | 'savedTab'
  | 'chat'
  | 'config'
  | 'launch'
  | 'preferences'
  | 'mount'
  | 'paneMenu'
>) {
  const { isActive, isVisible } = tabSurface
  const { paneTransportsRef } = paneHost
  const { sshReconnectOwnsTerminalErrors } = sshReconnect
  const { terminalError, terminalErrorsByPaneId } = errors
  const { terminalTab } = savedTab
  const { terminalManager } = mount
  // Why: the pane title's surface follows forced colors, so a toggle must re-render it.
  const forcedColors = useForcedColorsPalette()

  const {
    terminalBackground,
    titleUsesLightSurface,
    paneTitleBackground,
    terminalContentVisible,
    hiddenStartupStyle,
    terminalContainerStyle
  } = resolveTerminalPaneAppearance({ tabSurface, config, launch, preferences, forcedColors })
  const activePane = terminalManager?.getActivePane()
  const managedPanes = terminalManager?.getPanes() ?? []
  const activePaneRuntimeEnvironmentId = activePane
    ? (paneTransportsRef.current.get(activePane.id)?.getRuntimeEnvironmentId?.() ?? null)
    : undefined
  const showSshReconnectOverlay = isActive && isVisible && sshReconnectOwnsTerminalErrors

  useSshReconnectErrorOwnership({ sshReconnect, errors })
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

  const {
    menuAgentSessionId,
    menuAgentIdAvailable,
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
    tabSurface,
    paneHost,
    savedTab,
    chat,
    paneMenu,
    activePane,
    managedPanes
  })
  return {
    appearance: {
      terminalBackground,
      titleUsesLightSurface,
      paneTitleBackground,
      terminalContentVisible,
      hiddenStartupStyle,
      terminalContainerStyle
    },
    activeView: {
      activePane,
      activePaneRuntimeEnvironmentId,
      managedPanes,
      showSshReconnectOverlay,
      visibleLaunchRefusal,
      visibleTerminalError,
      showsChat: chat.effectiveChatViewMode || terminalTab?.viewMode === 'chat',
      activeAgentId
    },
    chatView: {
      menuAgentIds: { sessionId: menuAgentSessionId, agentIdAvailable: menuAgentIdAvailable },
      chatPane,
      chatPanePtyId,
      chatPaneResolvedAgent,
      chatPaneLaunchAgent,
      chatPaneOwnsTabWideLaunchDraft,
      activePaneIsChatLeaf,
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
}
