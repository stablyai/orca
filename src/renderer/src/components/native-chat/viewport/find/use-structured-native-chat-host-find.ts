import { useCallback, useMemo } from 'react'
import { waitForPromiseWithSignal } from '../../../../../../shared/concurrency/abort-signal-reason'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  NativeChatFindInput,
  NativeChatFindResult
} from '../../../../../../shared/native-chat/find/native-chat-session-find'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import type { NativeChatHostFind } from './native-chat-host-find'

/** Find over a structured chat's stored history, on the host that keeps its journal. */
export function useStructuredNativeChatHostFind(
  target: RuntimeClientTarget,
  sessionId: string,
  chat: {
    journalItems: readonly AgentJournalRenderItem[]
    liveJournalItems: readonly AgentJournalRenderItem[]
    historyWindow: { open: (sequence: number) => Promise<boolean> }
  }
): NativeChatHostFind {
  const search = useCallback(
    (input: NativeChatFindInput, signal: AbortSignal) =>
      waitForPromiseWithSignal(
        callStructuredAgentSession<NativeChatFindResult>(
          target,
          'agentSession.find',
          { sessionId, ...input },
          { signal }
        ),
        signal
      ),
    [sessionId, target]
  )
  const { journalItems: items, liveJournalItems: liveItems } = chat
  const openAt = chat.historyWindow.open
  return useMemo(() => ({ search, items, liveItems, openAt }), [items, liveItems, openAt, search])
}
