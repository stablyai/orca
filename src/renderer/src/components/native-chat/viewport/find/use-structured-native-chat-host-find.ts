import { useCallback, useMemo } from 'react'
import { waitForPromiseWithSignal } from '../../../../../../shared/concurrency/abort-signal-reason'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  NativeChatFindInput,
  NativeChatFindResult
} from '../../../../../../shared/native-chat/find/native-chat-session-find'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { RuntimeRpcResponse } from '../../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { unwrapRuntimeRpcResult } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { NativeChatHostFind } from './native-chat-host-find'

/** A local call through the subscription channel, whose unsubscribe aborts the host's work. */
async function findLocally(params: unknown, signal: AbortSignal): Promise<NativeChatFindResult> {
  const reply = Promise.withResolvers<RuntimeRpcResponse<unknown>>()
  const subscription = window.api.runtime.subscribe(
    { method: 'agentSession.find', params },
    reply.resolve
  )
  try {
    const response = await waitForPromiseWithSignal(
      subscription.then(() => reply.promise),
      signal
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: agentSession.find answers NativeChatFindResult.
    return unwrapRuntimeRpcResult(response) as NativeChatFindResult
  } finally {
    void subscription.then((stream) => stream.unsubscribe()).catch(() => {})
  }
}

/** Find over a structured chat's stored history, on the host that keeps its journal. */
export function useStructuredNativeChatHostFind(
  target: RuntimeClientTarget,
  sessionId: string,
  chat: {
    journalItems: readonly AgentJournalRenderItem[]
    liveJournalItems: readonly AgentJournalRenderItem[]
    historyWindow: {
      open: (sequence: number, signal?: AbortSignal) => Promise<boolean>
      returnToLive: () => void
    }
  }
): NativeChatHostFind {
  const search = useCallback(
    (input: NativeChatFindInput, signal: AbortSignal) =>
      target.kind === 'local'
        ? findLocally({ sessionId, ...input }, signal)
        : waitForPromiseWithSignal(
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
  const { open: openAt, returnToLive } = chat.historyWindow
  return useMemo(
    () => ({ search, items, liveItems, openAt, returnToLive }),
    [items, liveItems, openAt, returnToLive, search]
  )
}
