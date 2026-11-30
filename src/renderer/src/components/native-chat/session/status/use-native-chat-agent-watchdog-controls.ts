import { useMemo } from 'react'
import { useAppStore } from '../../../../store/index'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { paneAgentHostTerminal } from '@/lib/agent-session/resume/pane-agent-restart'
import { parsePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { chatAgentHistoryRestartPrompt } from '../../../../../../shared/native-chat/agent-presence/chat-agent-history-restart-prompt'
import type { ChatAgentWatchdogState } from '../../../../../../shared/native-chat/agent-presence/chat-agent-watchdog-policy'
import type { NativeChatAgentWatchdogControls } from './native-chat-agent-exit-actions'
import type { NativeChatAgentRestart } from './use-native-chat-agent-restart'
import {
  discardNativeChatHeldSends,
  holdNativeChatSend,
  useNativeChatHeldSends
} from './native-chat-held-sends'

function stopHostRestarts(paneKey: string): void {
  const host = paneAgentHostTerminal(paneKey)
  void callRuntimeRpc(
    host ? { kind: 'environment', environmentId: host.environmentId } : { kind: 'local' },
    'terminal.chatAgentState',
    host ? { terminal: host.handle, cancelRestart: true } : { paneKey, cancelRestart: true },
    { timeoutMs: 5_000 }
  ).catch(() => {
    // An older host has no automatic resume to stop.
  })
}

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
      onStopRetrying: () => stopHostRestarts(paneKey),
      ...(transcriptPath && restart
        ? {
            // The prompt waits with any kept messages and goes first, once the new session runs.
            onRestartWithHistory: () => {
              const kept = [...held]
              discardNativeChatHeldSends(paneKey)
              holdNativeChatSend(paneKey, chatAgentHistoryRestartPrompt(transcriptPath))
              for (const text of kept) {
                holdNativeChatSend(paneKey, text)
              }
              stopHostRestarts(paneKey)
              restart.restart('fresh')
            }
          }
        : {}),
      onClose: () => {
        const tabId = parsePaneKey(paneKey)?.tabId
        if (tabId) {
          discardNativeChatHeldSends(paneKey)
          useAppStore.getState().closeTab(tabId)
        }
      }
    }),
    [held, paneKey, restart, state, transcriptPath]
  )
}
