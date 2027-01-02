import { useCallback, useMemo } from 'react'
import { isOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { resolveStructuredSessionOrcaSessionId } from '../../../../runtime/native-chat/orchestration/structured-session-orca-session-id'
import type { NativeChatStructuredViewProps } from '../../native-chat-view-types'
import {
  runNativeChatTerminalPaneShortcut,
  type NativeChatPaneShortcut
} from '../routing/native-chat-pane-shortcut'
import type { NativeChatSurfaceMenu } from '../../use-native-chat-surface'
import { runChatPaneCommand } from '../routing/chat-pane-navigation'
import { runNativeChatSplitTarget } from '../routing/native-chat-layout-actions'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'

/** A structured chat's own menu rows and split target, for its chat surface. */
export function useStructuredNativeChatPaneCommands({
  pane,
  ownerWorktreeId,
  composerRef,
  sessionContext,
  handOff,
  rewind
}: {
  pane: Omit<NativeChatStructuredViewProps, 'mode'>
  sessionContext: { readMessages: () => readonly NativeChatMessage[]; epoch: string | null }
  ownerWorktreeId: string | null
  composerRef: React.RefObject<NativeChatComposerHandle | null>
  handOff: NativeChatSurfaceMenu['handOff']
  rewind?: NativeChatSurfaceMenu['rewind']
}): { menu: NativeChatSurfaceMenu; onSplit: (shortcut: NativeChatPaneShortcut) => boolean } {
  const { tabId, groupId, isVisible, sessionId, target } = pane
  const terminalPaneActions = pane.contextMenuActions
  const focusSource = useCallback(() => composerRef.current?.focus(), [composerRef])
  const resolveOrcaSessionId = useMemo(
    () =>
      isOrcaSessionId(sessionId)
        ? () => resolveStructuredSessionOrcaSessionId(target, sessionId)
        : undefined,
    [sessionId, target]
  )
  const onSplit = useCallback(
    (shortcut: NativeChatPaneShortcut) => {
      if (terminalPaneActions) {
        return runNativeChatTerminalPaneShortcut(shortcut, terminalPaneActions)
      }
      if (!groupId || shortcut === 'equalize') {
        return false
      }
      return shortcut === 'right' || shortcut === 'down'
        ? runNativeChatSplitTarget(
            { kind: 'workspace-tab', unifiedTabId: tabId, groupId },
            shortcut
          )
        : !!ownerWorktreeId && runChatPaneCommand(ownerWorktreeId, groupId, tabId, shortcut)
    },
    [ownerWorktreeId, groupId, tabId, terminalPaneActions]
  )
  const menu: NativeChatSurfaceMenu = {
    rewind,
    handOff,
    actions: terminalPaneActions,
    resolveOrcaSessionId,
    showTerminalPaneActions: terminalPaneActions !== undefined,
    chatSession:
      ownerWorktreeId && terminalPaneActions === undefined && isVisible
        ? {
            target,
            sessionId,
            worktreeId: ownerWorktreeId,
            agent: pane.agent,
            ...sessionContext,
            focusSource
          }
        : undefined,
    chatPane:
      ownerWorktreeId && groupId && terminalPaneActions === undefined
        ? { tabId, worktreeId: ownerWorktreeId, groupId, sessionId }
        : undefined
  }
  return { menu, onSplit }
}
