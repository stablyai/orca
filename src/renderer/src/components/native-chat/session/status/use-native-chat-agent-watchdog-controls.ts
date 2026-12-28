import { useMemo } from 'react'
import { useAppStore } from '../../../../store/index'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { chatAgentHistoryRestartPrompt } from '#shared/native-chat/agent-presence/chat-agent-history-restart-prompt'
import { chatAgentSavedHistoryRestartPrompt } from '#shared/native-chat/agent-presence/chat-agent-history-excerpt'
import type { ChatAgentWatchdogState } from '#shared/native-chat/agent-presence/chat-agent-watchdog-policy'
import type { NativeChatAgentWatchdogControls } from './native-chat-agent-exit-actions'
import type { NativeChatAgentRestart } from './use-native-chat-agent-restart'
import { discardNativeChatHeldSends, useNativeChatHeldSends } from './native-chat-held-sends'
import { stopNativeChatHostRestarts } from './native-chat-host-restarts-stop'
import { closeMountedTerminalLeaf } from '@/components/terminal-pane/layout/close/mounted-terminal-leaf-close-registry'

/** What the exit notice can do beyond Resume / Start fresh: stop the host's retries, restart with the old
 *  history, drop kept messages, or close the chat. */
export function useNativeChatAgentWatchdogControls(args: {
  paneKey: string
  state: ChatAgentWatchdogState | null
  transcriptPath: string | null | undefined
  restart: NativeChatAgentRestart | undefined
}): NativeChatAgentWatchdogControls {
  const { paneKey, state, transcriptPath, restart } = args
  const held = useNativeChatHeldSends(paneKey)
  return useMemo(
    () => ({
      state,
      heldCount: held.length,
      onDiscardHeld: () => discardNativeChatHeldSends(paneKey),
      onStopRetrying: () => void stopNativeChatHostRestarts(paneKey),
      ...(restart && (transcriptPath || state?.savedHistory)
        ? {
            // The prompt goes ahead of whatever waits then, once the new session runs. Once the session file is gone
            // the new session gets Orca's own saved copy of the chat.
            onRestartWithHistory: () =>
              restart.restart('fresh', {
                read: transcriptPath
                  ? () =>
                      stopNativeChatHostRestarts(paneKey).then(() =>
                        chatAgentHistoryRestartPrompt(transcriptPath)
                      )
                  : () =>
                      stopNativeChatHostRestarts(paneKey, true).then((history) =>
                        history ? chatAgentSavedHistoryRestartPrompt(history) : null
                      )
              })
          }
        : {}),
      onClose: () => {
        const pane = parsePaneKey(paneKey)
        if (pane) {
          discardNativeChatHeldSends(paneKey)
          // Only this chat's pane: a split tab keeps its other shells and agents.
          if (!closeMountedTerminalLeaf(pane.tabId, pane.leafId)) {
            useAppStore.getState().closeTab(pane.tabId)
          }
        }
      }
    }),
    [held, paneKey, restart, state, transcriptPath]
  )
}
