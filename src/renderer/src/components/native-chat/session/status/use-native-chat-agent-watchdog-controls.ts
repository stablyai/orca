import { useMemo } from 'react'
import { useAppStore } from '../../../../store/index'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { paneAgentHostTerminal } from '@/lib/agent-session/resume/pane-agent-restart'
import { parsePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { chatAgentHistoryRestartPrompt } from '../../../../../../shared/native-chat/agent-presence/chat-agent-history-restart-prompt'
import { chatAgentSavedHistoryRestartPrompt } from '../../../../../../shared/native-chat/agent-presence/chat-agent-history-excerpt'
import type { ChatAgentWatchdogState } from '../../../../../../shared/native-chat/agent-presence/chat-agent-watchdog-policy'
import type { NativeChatAgentWatchdogControls } from './native-chat-agent-exit-actions'
import type { NativeChatAgentRestart } from './use-native-chat-agent-restart'
import {
  discardNativeChatHeldSends,
  holdNativeChatSend,
  useNativeChatHeldSends
} from './native-chat-held-sends'

/** Stops the host's automatic resumes; with `history`, also fetches Orca's saved history of the chat. */
function stopHostRestarts(paneKey: string, history?: true): Promise<string | null> {
  const host = paneAgentHostTerminal(paneKey)
  return callRuntimeRpc<{ history?: string | null }>(
    host ? { kind: 'environment', environmentId: host.environmentId } : { kind: 'local' },
    'terminal.chatAgentState',
    {
      ...(host ? { terminal: host.handle } : { paneKey }),
      cancelRestart: true,
      ...(history ? { history } : {})
    },
    { timeoutMs: 5_000 }
  ).then(
    (reply) => reply.history ?? null,
    // An older host has no automatic resume to stop and no saved history.
    () => null
  )
}

/** Holds the history prompt ahead of any kept messages, then starts a new session that sends them once it runs. */
function restartWithPrompt(
  paneKey: string,
  prompt: string,
  kept: readonly string[],
  restart: NativeChatAgentRestart
): void {
  discardNativeChatHeldSends(paneKey)
  holdNativeChatSend(paneKey, prompt)
  for (const text of kept) {
    holdNativeChatSend(paneKey, text)
  }
  restart.restart('fresh')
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
      onStopRetrying: () => void stopHostRestarts(paneKey),
      ...(restart && transcriptPath
        ? {
            // The prompt waits with any kept messages and goes first, once the new session runs.
            onRestartWithHistory: () => {
              void stopHostRestarts(paneKey)
              restartWithPrompt(
                paneKey,
                chatAgentHistoryRestartPrompt(transcriptPath),
                [...held],
                restart
              )
            }
          }
        : restart && state?.savedHistory
          ? {
              // The session file is gone: the new session gets Orca's own saved copy of the chat.
              onRestartWithHistory: () => {
                const kept = [...held]
                void stopHostRestarts(paneKey, true).then((history) =>
                  history
                    ? restartWithPrompt(
                        paneKey,
                        chatAgentSavedHistoryRestartPrompt(history),
                        kept,
                        restart
                      )
                    : restart.restart('fresh')
                )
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
