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
  prependNativeChatHeldSend,
  removeNativeChatHeldSend,
  useNativeChatHeldSends
} from './native-chat-held-sends'

/** Stops the host's automatic resumes; with `history`, also fetches Orca's saved history of the chat. `sessionId`
 *  is the conversation the notice offered: a host whose chat moved on cancels and returns nothing. */
function stopHostRestarts(
  paneKey: string,
  sessionId: string | null | undefined,
  history?: true
): Promise<string | null> {
  const host = paneAgentHostTerminal(paneKey)
  return callRuntimeRpc<{ history?: string | null }>(
    host ? { kind: 'environment', environmentId: host.environmentId } : { kind: 'local' },
    'terminal.chatAgentState',
    {
      ...(host ? { terminal: host.handle } : { paneKey }),
      cancelRestart: true,
      ...(sessionId ? { sessionId } : {}),
      ...(history ? { history } : {})
    },
    { timeoutMs: 5_000 }
  ).then(
    (reply) => reply.history ?? null,
    // An older host has no automatic resume to stop and no saved history.
    () => null
  )
}

/** Puts the history prompt ahead of the messages waiting now, so it goes first once the new session runs. */
function holdHistoryPrompt(paneKey: string, prompt: string): () => () => void {
  return () => {
    prependNativeChatHeldSend(paneKey, prompt)
    return () => removeNativeChatHeldSend(paneKey, prompt)
  }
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
      onStopRetrying: () => void stopHostRestarts(paneKey, state?.sessionId),
      ...(restart && transcriptPath
        ? {
            // The prompt goes ahead of any kept messages, once the new session runs.
            onRestartWithHistory: () => {
              // After the host's stop, so no automatic resume races the new session.
              restart.restart('fresh', () =>
                stopHostRestarts(paneKey, state?.sessionId).then(() =>
                  holdHistoryPrompt(paneKey, chatAgentHistoryRestartPrompt(transcriptPath))
                )
              )
            }
          }
        : restart && state?.savedHistory
          ? {
              // The session file is gone: the new session gets Orca's own saved copy of the chat, or none starts.
              onRestartWithHistory: () => {
                restart.restart('fresh', () =>
                  stopHostRestarts(paneKey, state?.sessionId, true).then((history) =>
                    history
                      ? holdHistoryPrompt(paneKey, chatAgentSavedHistoryRestartPrompt(history))
                      : null
                  )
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
