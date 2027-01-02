import { useMemo } from 'react'
import type { NativeChatLiveSession } from '../terminal/read/native-chat-live-session-contract'
import type { useStructuredAgentSession } from './use-structured-agent-session'
import type { structuredChatHistoryPhase } from '../status/native-chat-view-state'

type StructuredChatController = Pick<
  ReturnType<typeof useStructuredAgentSession>,
  | 'messages'
  | 'status'
  | 'isWorking'
  | 'error'
  | 'hasOlder'
  | 'loadingOlder'
  | 'olderHistoryGeneration'
  | 'transcriptGeneration'
  | 'initialHistoryAutoLoad'
  | 'loadOlder'
  | 'retainHistory'
  | 'trimHistory'
  | 'keepPageFrom'
  | 'readCurrent'
  | 'catchUpFailed'
  | 'contextClear'
  | 'historyWindow'
>

/** Keep the shared transcript loading until structured history is known. */
export function useStructuredChatLiveSession(
  controller: StructuredChatController,
  historyPhase: ReturnType<typeof structuredChatHistoryPhase>,
  sessionId: string,
  agent: NativeChatLiveSession['agent'],
  hostReachable: boolean
): NativeChatLiveSession {
  return useMemo<NativeChatLiveSession>(
    () => ({
      messages: controller.messages,
      status:
        controller.status === 'error'
          ? 'error'
          : historyPhase !== 'known'
            ? 'loading'
            : controller.isWorking
              ? 'working'
              : controller.messages.length === 0
                ? 'empty'
                : 'ready',
      sessionId,
      agent,
      ...(controller.error ? { error: controller.error } : {}),
      // Older pages can't load while the host is unreachable, so the row waits for it.
      hasMore: controller.hasOlder && hostReachable,
      loadingEarlier: controller.loadingOlder,
      olderHistoryGeneration: controller.olderHistoryGeneration,
      transcriptGeneration: controller.transcriptGeneration,
      initialHistoryAutoLoad: controller.initialHistoryAutoLoad,
      loadEarlier: controller.loadOlder,
      retainHistory: controller.retainHistory,
      trimHistory: controller.trimHistory,
      keepPageFrom: controller.keepPageFrom,
      readPhase:
        controller.status === 'loading'
          ? 'loading'
          : controller.status === 'error'
            ? 'error'
            : 'ready',
      readCurrent: controller.readCurrent,
      catchUpFailed: controller.catchUpFailed,
      conversationKey: controller.contextClear.conversationKey,
      ...(controller.historyWindow.shown
        ? {
            returnToLive: controller.historyWindow.returnToLive,
            beginQuestionLive: controller.historyWindow.beginQuestionLive
          }
        : {})
    }),
    [controller, historyPhase, agent, sessionId, hostReachable]
  )
}
